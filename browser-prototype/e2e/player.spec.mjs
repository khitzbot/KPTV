import { test, expect } from '@playwright/test';
import { createReadStream } from 'node:fs';
import { start } from '../src/server.mjs';

// A synthetic origin backed entirely by the bundled demo. No upstream requests.
async function fixtureFeed(url) {
  const { origin, pathname } = new URL(url);
  if (origin !== 'https://video.invalid' || !/^\/(index\.m3u8|part0[0-4]\.ts)$/.test(pathname)) {
    throw new Error('Unknown test fixture');
  }
  return {
    url, status: 200,
    headers: { 'content-type': pathname.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl' },
    stream: createReadStream(new URL('../demo/orbit' + pathname, import.meta.url)),
  };
}

let app;
test.beforeEach(async ({ context, page }) => {
  app = await start({ port: 0, fetcher: fixtureFeed, homepage: 'http://operator.invalid/' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== app.url || url.pathname === '/api/share') return route.abort();
    return route.continue();
  });
  await page.goto(app.url);
  await expect(page.locator('#count')).toHaveText('3');
});
test.afterEach(() => app?.close());

const button = (page, name) => page.getByRole('button', { name, exact: true });
async function playing(page, title, dimensions = [1280, 720]) {
  const video = page.locator('video');
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect.poll(() => video.evaluate(v => [v.paused, v.videoWidth, v.videoHeight]))
    .toEqual([false, ...dimensions]);
  const t = await video.evaluate(v => v.currentTime);
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(t + .12);
  await expect(page.locator('#failure')).toBeHidden();
}

test('all three local demos decode and channel navigation wraps', async ({ page }) => {
  await playing(page, 'Alpine Dusk');
  for (const [name, title, id] of [
    ['Next channel', 'Ocean Drift', 'tide'],
    ['Next channel', 'Polar Night', 'orbit'],
    ['Next channel', 'Alpine Dusk', 'ridge'],
    ['Previous channel', 'Polar Night', 'orbit'],
  ]) {
    const segment = page.waitForResponse(app.url + '/demo/' + id + '/part00.ts');
    await button(page, name).click();
    expect((await segment).ok()).toBe(true);
    await playing(page, title);
    await expect(page.locator('.tune[aria-current="true"]')).toHaveText(new RegExp(title));
    await expect(page.locator('video')).toHaveJSProperty('loop', true);
  }
});

test('pause, seek, resume, volume and fullscreen work', async ({ page }) => {
  await playing(page, 'Alpine Dusk');
  const video = page.locator('video');
  await button(page, 'Pause').click();
  await expect(video).toHaveJSProperty('paused', true);
  await page.getByRole('slider', { name: 'Seek' }).fill('500');
  await expect.poll(() => video.evaluate(v => v.currentTime)).toBeCloseTo(5, 1);
  await page.locator('#stage').press('Space');
  await playing(page, 'Alpine Dusk');
  await button(page, 'Unmute').click();
  await expect(video).toHaveJSProperty('muted', false);
  await page.getByRole('slider', { name: 'Volume' }).fill('45');
  await expect(video).toHaveJSProperty('volume', .45);
  await page.locator('#stage').press('m');
  await expect(video).toHaveJSProperty('muted', true);
  await button(page, 'Fullscreen').click();
  await button(page, 'Exit fullscreen').click();
  await expect(button(page, 'Fullscreen')).toBeVisible();
});

test('search matches group and number, favorites persist across refresh', async ({ page }) => {
  const search = page.getByRole('searchbox');
  await page.locator('#stage').press('/');
  await expect(search).toBeFocused();
  await search.fill('coast');
  await expect(page.locator('.tune')).toContainText('Ocean Drift');
  await button(page, 'Favorite Ocean Drift').click();
  await search.fill('channel 03');
  await expect(page.locator('.tune')).toContainText('Polar Night');
  await button(page, 'Favorites').click();
  await expect(page.locator('#channels')).toContainText('No matching channels');
  await page.reload();
  await button(page, 'Favorites').click();
  await expect(page.locator('.tune')).toContainText('Ocean Drift');
  await button(page, 'Favorite Ocean Drift').click();
  await expect(page.locator('#count')).toHaveText('0');
  await button(page, 'All channels').click();
  await expect(page.locator('#count')).toHaveText('3');
});

test('source and device tabs open without opening any remote site or network listener', async ({ page }) => {
  const dialog = page.getByRole('dialog');
  await button(page, 'Sources').click();
  await expect(dialog.getByRole('heading', { name: 'Watch with your provider' })).toBeVisible();
  for (const [name, pane] of [['MAG input','input'],['Playlist','playlist'],['MAG output','output'],['Web player','web']]) {
    await button(dialog, name).click();
    await expect(dialog.locator('#' + pane)).toBeVisible();
    await expect(button(dialog, name)).toHaveAttribute('aria-pressed', 'true');
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await button(page, 'Send playlist to MAG').click();
  await expect(dialog.locator('#output')).toBeVisible();
  await button(dialog, 'Close').click();
  await expect(dialog).toBeHidden();
});

test('importing and removing a local M3U plays a fixture through the gateway', async ({ page }) => {
  await button(page, 'Add playlist').click();
  await button(page, 'Import playlist').click();
  await expect(page.locator('#message')).toContainText('Choose one local file');
  await page.locator('#file').setInputFiles({
    name: 'example.m3u', mimeType: 'audio/x-mpegurl',
    buffer: Buffer.from('#EXTM3U\n#EXTINF:-1,Sample TV\nhttps://video.invalid/index.m3u8\n'),
  });
  await button(page, 'Import playlist').click();
  await playing(page, 'Sample TV');
  await expect(page.locator('#count')).toHaveText('4');
  await button(page, 'Add playlist').click();
  await button(page, 'Remove imported channels').click();
  await playing(page, 'Alpine Dusk');
  await expect(page.locator('#count')).toHaveText('3');
});

test('narrow phone layout allows touch navigation with no horizontal scrolling', async ({ browser }) => {
  const phone = await browser.newPage({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  try {
    await phone.route('**/*', route => new URL(route.request().url()).origin === app.url ? route.continue() : route.abort());
    await phone.goto(app.url);
    await phone.getByTitle('Ocean Drift', { exact: true }).tap();
    await playing(phone, 'Ocean Drift');
    await expect(phone.locator('aside')).toBeInViewport();
    await button(phone, 'My provider').tap();
    await button(phone, 'MAG input').tap();
    await expect(phone.locator('#input')).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    expect(await phone.locator('dialog').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  } finally {
    await phone.close();
  }
});

test('browser-generated camera preview starts and releases the track on disconnect', async ({ page }) => {
  await playing(page, 'Alpine Dusk');
  await button(page, 'My provider').click();
  await button(page, 'MAG input').click();
  await expect(button(page, 'View MAG input')).toBeDisabled();
  await button(page, 'List video inputs').click();
  await expect(page.locator('#camera')).toContainText(/fake_device/i);
  await page.locator('#camera').selectOption({ index: 1 });
  await button(page, 'View MAG input').click();
  await expect(page.locator('#badge')).toHaveText('USB');
  const video = page.locator('video');
  const track = await video.evaluateHandle(v => v.srcObject.getVideoTracks()[0]);
  await expect.poll(() => video.evaluate(v => !v.paused && v.videoHeight > 0 && v.currentTime > .1)).toBe(true);
  expect(await track.evaluate(t => t.readyState)).toBe('live');
  await button(page, 'Disconnect').click();
  expect(await track.evaluate(t => t.readyState)).toBe('ended');
  await playing(page, 'Alpine Dusk');
});
