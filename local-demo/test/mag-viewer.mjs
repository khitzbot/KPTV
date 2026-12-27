import assert from 'node:assert/strict';
import {chromium} from '../../browser-prototype/node_modules/playwright/index.mjs';
import {startDemo} from '../server.mjs';

const app=await startDemo({port:0,referencePort:0,mag:{adapter:'loopback',port:0}});
let browser;
try {
  browser=await chromium.launch({channel:'chrome',headless:true});
  const view=await browser.newPage({viewport:{width:1280,height:720}});
  const errors=[];
  view.on('pageerror',e=>errors.push(e.message));
  view.on('console',msg=>{if(msg.type()==='error')console.error(msg.text());});
  const origin=app.tv.origin;
  await view.goto(origin);
  await view.waitForSelector('#card0.active');
  assert.equal(await view.locator('.card').count(),3);
  const boxes=await view.locator('.card').evaluateAll(cards=>cards.map(c=>c.getBoundingClientRect().toJSON()));
  assert.ok(boxes.every(r=>r.top===boxes[0].top && r.right<=1280 && r.bottom<620));
  if(process.argv.includes('--screenshots')) {
    await view.evaluate(()=>document.fonts.ready);
    await view.screenshot({path:'mag-home.png'});
  }
  await view.keyboard.press('ArrowRight');
  assert.equal(await view.locator('h1').textContent(),'Ocean Drift');
  await view.keyboard.press('Enter');
  await view.waitForFunction(()=>document.querySelector('video').currentTime>1 && document.querySelector('video').videoWidth===1280);
  await view.keyboard.press('Escape');
  await view.waitForSelector('#card1.active');
  for (const [i,id] of ['ridge','tide','orbit'].entries()) {
    const response=view.waitForResponse(origin+'/live/'+id+'.m3u8');
    await view.keyboard.press(String(i+1));
    assert.equal((await response).status(),200);
    await view.waitForFunction(()=>document.querySelector('video').currentTime>.5 && !document.querySelector('video').paused);
  }
  const start=await view.locator('video').evaluate(v=>v.currentTime);
  await view.waitForFunction(t=>document.querySelector('video').currentTime>t+12,start,{timeout:25000});
  assert.deepEqual(errors,[]);
  console.log('Browser decoded every channel and stayed in playback across a clip boundary.');
  await view.close();

  const native=await browser.newPage({viewport:{width:720,height:576}});
  native.on('pageerror',e=>errors.push(e.message));
  await native.addInitScript(()=>{
    window.calls=[];
    window.stbEvent={};
    window.gSTB={
      InitPlayer(){window.calls.push('init');},SetLoop(i){window.calls.push('loop '+i);},
      Play(url){window.calls.push(url);},Stop(){window.calls.push('stop');},
    };
  });
  await native.goto(origin);
  const keys=['ArrowLeft','Enter','ArrowRight','2','Backspace'];
  for(const k of keys) await native.keyboard.press(k);
  assert.deepEqual(await native.evaluate(()=>window.calls),[
    'init','loop 1','ffmpeg '+origin+'/live/orbit.m3u8','stop',
    'loop 1','ffmpeg '+origin+'/live/ridge.m3u8','stop',
    'loop 1','ffmpeg '+origin+'/live/tide.m3u8','stop',
  ]);
  assert.equal(await native.locator('#menu').isVisible(),true);
  await native.keyboard.press('1');
  await native.evaluate(()=>window.stbEvent.onEvent(5));
  assert.ok(await native.locator('#problem').textContent());
  assert.equal(await native.locator('#menu').isVisible(),true);
  assert.deepEqual(errors,[]);
  console.log('The simulated native player received the expected initialization, three stream choices, loop and stop commands. Error recovery returned to the channel list.');
} finally {await browser?.close();await app.close();}
