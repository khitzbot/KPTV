import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {buildPhoneSource} from '../phone/bundle.mjs';
const source=await buildPhoneSource('https://fixture.chatgpt.site');
const {default:demo}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const site='https://local.invalid';
const env={DEMO_REGISTRATION_HASH:'',MEDIA_NONCE:randomBytes(32).toString('hex')};
const local=path=>demo.fetch(new Request(new URL(path,site)), env);

test('the independent phone demo limits its menu to a synthetic test enrollment',async t=>{
  t.mock.method(Date,'now',()=>Date.parse('2026-12-27T05:00:00Z'));
  const label='02:'+randomBytes(5).toString('hex').match(/../g).join(':').toUpperCase();
  env.DEMO_REGISTRATION_HASH=createHash('sha256').update(label).digest('hex');
  const landing=await local('/c/');
  assert.equal(landing.status,200);
  assert.doesNotMatch(await landing.text(),/\.m3u\b|<form/);
  const api='/portal.php?type=itv&action=get_all_channels';
  assert.equal((await local(api)).status,403);
  const req=new Request(site+api,{headers:{cookie:'mac='+encodeURIComponent(label)}});
  const menu=await (await demo.fetch(req,env)).json();
  assert.deepEqual(menu.js.data.map(x=>x.name),['Alpine Dusk','Ocean Drift','Polar Night']);
  for(const c of menu.js.data) {
    const index=new URL(c.cmd.slice(7));
    const body=await (await local(index.pathname)).text();
    const urls=body.trim().split('\n').filter(l=>!l.startsWith('#'));
    assert.equal(urls.length,6);
    for(const path of urls) {
      const s=await local(new URL(path,index).pathname);
      assert.equal(s.status,200);
      const b=new Uint8Array(await s.arrayBuffer());
      assert.equal(b[0],0x47);
      assert.equal(b.length%188,0);
    }
  }
  Date.now.mock.mockImplementation(()=>Date.parse('2026-12-28T04:40:00Z'));
  for(const path of ['/','/c/',api,menu.js.data[0].cmd.slice(7),'/art/ridge.jpg']){
    assert.equal((await local(path)).status,410);
  }
});
