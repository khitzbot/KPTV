import { test, expect } from '@playwright/test';
import { start } from '../src/server.mjs';

test('provider opens only on demand, in an isolated tab, without adding an identity', async ({page, context}) => {
  const server=await start({port:0,homepage:'http://operator.invalid/'});
  const outside=[];
  try {
    await context.route('**/*',route=>{
      const request=route.request();
      if(new URL(request.url()).origin===server.url) return route.continue();
      outside.push({url:request.url(),referer:request.headers().referer});
      return route.fulfill({contentType:'text/html',body:'<title>Mock provider</title>'});
    });
    await page.goto(server.url);
    await page.getByRole('button',{name:'My provider'}).click();
    await expect(page.locator('#providerDomain')).toHaveText('operator.invalid');
    await expect(page.locator('#homeNote')).toContainText('HTTP');
    expect(outside).toEqual([]);
    const popup=context.waitForEvent('page');
    await page.locator('#openHome').click();
    const other=await popup;
    await expect(other).toHaveTitle('Mock provider');
    expect(await other.evaluate(()=>window.opener===null)).toBe(true);
    await other.close();
    await page.locator('#website').fill('https://watch.invalid/player/');
    const player=context.waitForEvent('page');
    await page.getByRole('button',{name:'Open web player'}).click();
    const web=await player;
    await expect(web).toHaveTitle('Mock provider');
    expect(outside).toEqual([{url:'http://operator.invalid/',referer:undefined},{url:'https://watch.invalid/player/',referer:undefined}]);
  } finally {server.close();}
});
