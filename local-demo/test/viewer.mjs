import assert from 'node:assert/strict';
import { chromium } from '../../browser-prototype/node_modules/playwright/index.mjs';
import { startDemo } from '../server.mjs';

const app = await startDemo({port:0,referencePort:0});
let browser;
try {
  browser=await chromium.launch({channel:'chrome',headless:true});
  const errors=[],outside=[];
  const page=await browser.newPage({viewport:{width:1400,height:940}});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if (url.origin===app.url) return route.continue();
    outside.push(url.origin);
    return route.abort();
  });
  await page.goto(app.url);
  await page.getByText('27 of 27 matched',{exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('video').currentTime>.35);
  assert.equal(await page.locator('details').count(),27);
  if(process.argv.includes('--screenshots')) await page.screenshot({path:'desktop-check.png'});
  await page.getByRole('button',{name:'Catalogue'}).click();
  assert.equal(await page.locator('details').count(),6);
  await page.getByText('Program search',{exact:true}).click();
  assert.equal(await page.locator('details[open] code').count(),5);
  await page.getByRole('button',{name:'Media',exact:true}).click();
  assert.equal(await page.locator('details').count(),21);
  for (const id of ['tide','orbit','ridge']) {
    const s=page.waitForResponse(app.url+'/sample/'+id+'/part00.ts');
    await page.locator('#channel').selectOption(id);
    assert.equal((await s).status(),200);
    await page.waitForFunction(()=>{const v=document.querySelector('video');return v.videoWidth===1280&&v.currentTime>.25&&!v.paused;});
  }
  const post=page.waitForResponse(app.url+'/run');
  await page.getByRole('button',{name:'Run again'}).click();
  assert.equal((await (await post).json()).passed,27);
  const download=page.waitForEvent('download');
  await page.getByText('JSON report').click();
  assert.equal(await (await download).failure(),null);
  await page.getByRole('button',{name:'All',exact:true}).click();
  await page.setViewportSize({width:375,height:812});
  if(process.argv.includes('--screenshots')) await page.screenshot({path:'mobile-check.png'});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(outside,[]);
  assert.deepEqual(errors,[]);
  assert.equal(await page.locator('#error').isVisible(),false);
  console.log('Verified 3 HLS clips in Chrome, 27 results, both filters, request details, rerun, JSON download and 375px layout. No outside requests.');
} finally {
  await browser?.close();
  await app.close();
}
