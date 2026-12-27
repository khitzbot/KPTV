import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Agent, get } from 'node:https';
import { once } from 'node:events';
import { Registry, protectedServer } from '../guard.mjs';

const fixtures = JSON.parse(execFileSync(process.env.PYTHON || 'python',
  [fileURLToPath(new URL('fixtures.py',import.meta.url))], {encoding:'utf8',windowsHide:true}));
const record = {
  fingerprint256:new X509Certificate(fixtures.client.cert).fingerprint256,
  accountId:'fixture-account', deviceId:'unit-01', status:'active',
};
async function setup(t) {
  const registry=new Registry(), log=[], accepted=[];
  const server=protectedServer({
    ...fixtures.server, deviceCA:fixtures.ca, registry, audit:entry=>log.push(entry),
    handler(req,res,principal) { accepted.push(principal); res.writeHead(204).end(); },
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const agent = new Agent({keepAlive:true,maxSockets:1});
  t.after(()=>{ agent.destroy(); server.close(); });
  function request(withCertificate=true) {
    return new Promise((resolve,reject)=>{
      get({hostname:'127.0.0.1',port:server.address().port,ca:fixtures.ca,agent,
        ...(withCertificate?fixtures.client:{})},response=>{
        response.resume();
        response.on('end',()=>resolve(response.statusCode));
      }).on('error',reject);
    });
  }
  return {registry,log,accepted,request};
}

test('enrollment supplies an immutable server-owned account to the handler',async t=>{
  const {registry,log,accepted,request}=await setup(t);
  registry.replace([record]);
  assert.equal(await request(),204);
  assert.deepEqual(accepted,[{accountId:record.accountId,deviceId:record.deviceId}]);
  assert.ok(Object.isFrozen(accepted[0]));
  assert.equal(log[0].outcome,'registered');
  assert.deepEqual(Object.keys(log[0]).sort(),['at','eventId','outcome']);
});
test('valid certificates also require an active registration on each request',async t=>{
  const {registry,log,accepted,request}=await setup(t);
  assert.equal(await request(),403);
  registry.replace([record]);
  assert.equal(await request(),204);
  for(const status of ['revoked','disabled']) {
    registry.replace([{...record,status}]);
    assert.equal(await request(),403);
  }
  assert.equal(accepted.length,1);
  assert.deepEqual(log.map(v=>v.outcome),['not_registered','registered','revoked','disabled']);
});
test('inconsistent registry reload invalidates previous grants',async t=>{
  const {registry,request}=await setup(t);
  registry.replace([record]);
  assert.throws(()=>registry.replace([record,record]),TypeError);
  assert.equal(await request(),403);
});
test('TLS requires a device certificate before dispatch',async t=>{
  const {registry,request,accepted}=await setup(t);
  registry.replace([record]);
  await assert.rejects(request(false),e=>/TLS|SSL|ECONNRESET/.test(e.code));
  assert.equal(accepted.length,0);
});
