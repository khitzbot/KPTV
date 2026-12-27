import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { start, validPair, providerHome } from '../src/server.mjs';
import { magPlaylist, demos } from '../src/relay.mjs';

test('embedded portal playlist uses local paths and the MAG media selector', () => {
  const content = magPlaylist('http://192.168.1.7:8793/example',demos);
  assert.equal(content.split('ffmpeg ').length,4);
  assert.equal(content.trim().split('\r\n').length,7);
  assert.match(content,/^#EXTM3U\r\n#EXTINF:0,Alpine Dusk\r\nffmpeg http:\/\/192.168.1.7:8793\/example\/demo\/ridge\/index.m3u8/);
});
test('device selection checks the local subnet without starting a LAN listener',()=>{
  const nics=[{address:'192.168.1.6',netmask:'255.255.255.0'}];
  const match=box=>validPair(nics[0].address,box,nics);
  assert.ok(match('192.168.1.5'));
  for(const ip of ['192.168.1.6','192.168.5.3','192.168.1.255','192.168.1.0','']) assert.equal(match(ip),false);
});
test('a clean installation works without a private provider preference',async()=>{
  assert.equal(await providerHome(new URL('missing.json', import.meta.url)),null);
});
test('local channel import, nested variant, media and removal use synthetic data',async t=>{
  const data = new Map([
    ['https://media.invalid/feed.m3u8?fixture=1','#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2300000\nhd/index.m3u8\n'],
    ['https://media.invalid/hd/index.m3u8','#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5.0,\nfile.ts\n#EXT-X-ENDLIST\n'],
    ['https://media.invalid/hd/file.ts','test segment'],
  ]);
  let calls = 0;
  const app=await start({port:0,fetcher:async url=>{
    calls++;
    assert.ok(data.has(url));
    return {stream:Readable.from([data.get(url)]),url,status:200,headers:{'content-type':'video/mp2t'}};
  }});
  t.after(()=>app.close());
  const post=(path,body)=>fetch(app.url+'/api/'+path,{method:'POST',body:JSON.stringify(body),headers:{origin:app.url,'content-type':'application/json'}});
  const state=await (await fetch(app.url+'/api/library')).json();
  assert.equal(state.box,null);
  assert.equal(state.channels.length,3);
  assert.equal(calls,0);
  const imported=await (await post('import',{url:[...data.keys()][0],name:'Demo channel'})).json();
  assert.doesNotMatch(JSON.stringify(imported),/media\.invalid|fixture/);
  const entry=app.url+imported.channels[0].path;
  let path=entry;
  for(let i=0;i<2;i++) {
    const manifest=await (await fetch(path)).text();
    assert.match(manifest,/^#EXTM3U/);
    assert.doesNotMatch(manifest,/media\.invalid|fixture/);
    path=new URL(manifest.split('\n').find(l=>l&&!l.startsWith('#')),path);
  }
  assert.equal(await (await fetch(path)).text(),'test segment');
  assert.equal(calls,4);
  assert.equal((await post('clear',{})).status,200);
  assert.equal((await fetch(entry)).status,404);
});
