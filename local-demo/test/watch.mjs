import assert from 'node:assert/strict';
import { chromium } from '../../browser-prototype/node_modules/playwright/index.mjs';
import { startDemo } from '../server.mjs';

const app = process.argv.includes('--running') ? null : await startDemo({port:0, referencePort:0});
const origin = app?.url ?? 'http://127.0.0.1:8794';
let browser;
try {
  browser = await chromium.launch({channel:'chrome', headless:true});
  const context = await browser.newContext({serviceWorkers:'block'});
  const errors = [], outside = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    outside.push(url.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  const home = await page.goto(origin + '/watch');
  assert.equal(home.status(), 200);
  await page.waitForSelector('#card0.active');
  assert.equal(await page.locator('.card').count(), 3);
  for (const [i, id] of ['ridge', 'tide', 'orbit'].entries()) {
    const manifest = origin + '/live/' + id + '.m3u8';
    const prefix = origin + '/sample/' + id + '/';
    const [playlist, segment] = await Promise.all([
      page.waitForResponse(manifest),
      page.waitForResponse(r => r.url().startsWith(prefix) && /\/part0[0-4]\.ts$/.test(new URL(r.url()).pathname)),
      page.keyboard.press(String(i + 1)),
    ]);
    assert.equal(playlist.status(), 200);
    assert.ok(segment.ok(), id);
    const parts = (await playlist.text()).split(/\r?\n/).filter(line => line && !line.startsWith('#'));
    assert.ok(parts.length && parts.every(part => new URL(part, manifest).href.startsWith(prefix)), id);
    // The live player may seek forward on startup. Check actual frame delivery and time progression.
    await page.waitForFunction(() => {
      const v = document.querySelector('video');
      return !v.paused && v.videoWidth === 1280 && v.videoHeight === 720 && v.readyState >= 2;
    });
    const start = await page.locator('video').evaluate(v => v.currentTime);
    await page.waitForFunction(t => {
      const v = document.querySelector('video');
      const q = v.getVideoPlaybackQuality();
      return !v.paused && !v.error && v.currentTime > t + 0.6 && q.totalVideoFrames - q.droppedVideoFrames >= 8;
    }, start);
    assert.equal(await page.locator('#problem').textContent(), '');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#card' + i + '.active', {state:'visible'});
  }
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log('Chrome played all three 720p channels through ' + origin + '/watch. Every request stayed on the forwarding port.');
} finally {
  await browser?.close();
  await app?.close();
}
