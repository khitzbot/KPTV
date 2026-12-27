import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createCatalog } from '../catalog.mjs';
import { startDemo } from '../server.mjs';
import { evaluate } from '../compare.mjs';

let app, catalog;
before(async()=>{
  catalog=await createCatalog();
  app=await startDemo({port:0,referencePort:0});
});
after(async()=>{ await app?.close(); });

test('all application requests and complete HTTP responses match the fixed reference',()=>{
  assert.notEqual(app.url,app.reference);
  assert.match(app.url,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(app.reference,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(app.report.cases.length,27);
  assert.equal(app.report.passed,27);
  assert.equal(app.report.responseBodyBytes,catalog.reduce((sum,x)=>sum+x.body.length,0));
  for (const row of app.report.cases) {
    assert.ok(Object.values(row.checks).every(Boolean),row.id);
    assert.equal(row.requestDigest.expected,row.requestDigest.mock);
    assert.equal(row.replyDigest.mock,row.replyDigest.forwarder);
    assert.equal(row.httpResponseDigest.direct,row.httpResponseDigest.forwarded);
    assert.ok(row.responseWireBytes>row.responseBodyBytes);
  }
});

test('simultaneous catalogue, guide, POST, redirect, error and binary results stay paired',async()=>{
  const batch=[...catalog,...catalog.slice().reverse()];
  await Promise.all(batch.map(async item=>{
    const res=await fetch(app.url+item.path,{
      redirect:'manual',method:item.method,
      ...(item.method==='POST'?{body:item.request,headers:{'Content-Type':'application/json; charset=utf-8'}}:{}),
    });
    assert.equal(res.status,item.status,item.id);
    assert.equal(res.headers.get('content-type'),item.type);
    if (item.extra?.Location) assert.equal(res.headers.get('location'),item.extra.Location);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),item.body,item.id);
  }));
});

test('regular clients can only watch the fixed channels through the forwarder',async()=>{
  for (const path of ['/watch','/sample/channels','/live/ridge.m3u8','/sample/ridge/part00.ts']) {
    assert.equal((await fetch(app.reference+path)).status,404,path);
  }
  const watch=await fetch(app.url+'/watch');
  assert.equal(watch.status,200);
  assert.match(await watch.text(),/src="\/tv\.js"/);
  const {channels}=await (await fetch(app.url+'/sample/channels')).json();
  assert.equal(channels.length,3);
  for (const {id} of channels) {
    const playlist=await fetch(app.url+'/live/'+id+'.m3u8');
    assert.equal(playlist.status,200);
    const parts=(await playlist.text()).split('\n').filter(line=>line && !line.startsWith('#'));
    assert.equal(parts.length,6);
    for (const part of parts) {
      assert.ok(part.startsWith('/sample/'+id+'/'));
      const source=catalog.find(item=>item.path===part.split('?')[0]);
      assert.ok(source,part);
      const result=await fetch(app.url+part);
      assert.equal(result.status,200);
      assert.deepEqual(Buffer.from(await result.arrayBuffer()),source.body);
    }
  }
  const range=await fetch(app.url+'/sample/ridge/part00.ts?v=0',{headers:{Range:'bytes=0-187'}});
  assert.equal(range.status,206);
  assert.equal((await range.arrayBuffer()).byteLength,188);
  for(const path of ['/live/unknown.m3u8','/sample/ridge/part05.ts?v=0','/sample/tide/part00.ts?v=1&extra=1']) {
    assert.equal((await fetch(app.url+path)).status,404,path);
  }
});

test('repeating the run produces fresh receipts, same hashes and an accurate public report',async()=>{
  const original=app.report;
  const result=await fetch(app.url+'/run',{method:'POST',headers:{Origin:app.url,'X-Demo-Run':'verify'}});
  assert.equal(result.status,200);
  const next=await result.json();
  assert.notEqual(next.completed,original.completed);
  assert.deepEqual(next.cases,original.cases);
  assert.deepEqual(await (await fetch(app.url+'/report.json')).json(),next);
});

test('the comparator reports one changed body byte, changed request digest or changed header',()=>{
  const data={status:200,headers:['Content-Length','3'],body:Buffer.from('abc'),raw:Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc')};
  const item={...data,request:Buffer.alloc(0)};
  const evidence={input:'A',received:'A',output:'B',sent:'B'};
  const compare=(output,rec=evidence)=>evaluate(item,'A',rec,data,output);
  assert.ok(compare(data).passed);
  const changed={...data,body:Buffer.from(data.body),raw:Buffer.from(data.raw)};
  changed.body[2]^=1;
  changed.raw[changed.raw.length-1]^=1;
  const diff=compare(changed);
  assert.equal(diff.checks.body,false);
  assert.equal(diff.checks.fullResponse,false);
  assert.equal(diff.passed,false);
  assert.equal(compare(data,{...evidence,received:'changed'}).checks.request,false);
  assert.equal(compare({...data,headers:['Content-Length','2']}).checks.headers,false);
});
