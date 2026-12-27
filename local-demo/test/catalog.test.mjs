import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createCatalog } from '../catalog.mjs';

const records = await createCatalog();
const byId = new Map(records.map(record => [record.id, record]));
const byPath = new Map(records.map(record => [record.path, record]));

test('the catalogue contains exactly 27 unique cases with binary payloads', () => {
  assert.equal(records.length, 27);
  assert.equal(byId.size, records.length);
  assert.equal(byPath.size, records.length);
  for (const record of records) {
    assert.match(record.path, /^\/sample\//);
    assert.ok(Buffer.isBuffer(record.request));
    assert.ok(Buffer.isBuffer(record.body));
    assert.ok(record.type && record.label);
    if (record.id === 'search') continue;
    assert.equal(record.method, 'GET');
    assert.equal(record.request.length, 0);
  }
});

test('the guide keeps its repeated query keys and matches the UTF-8 search result', () => {
  const guide = byId.get('guide');
  assert.equal(guide.path, '/sample/guide?channel=ridge&day=1&tag=HD%20TV&tag=Nature');
  const info = JSON.parse(guide.body);
  assert.deepEqual(info.tags, ['HD TV', 'Nature']);
  const search = byId.get('search');
  assert.equal(search.method, 'POST');
  assert.equal(search.path, '/sample/search');
  assert.equal(search.request.toString(), '{\r\n  "query" : "Crépuscule",\r\n  "limit" : 1\r\n}\r\n');
  const { query, limit } = JSON.parse(search.request);
  const matches = info.programs.filter(p => p.title.includes(query)).slice(0, limit);
  assert.equal(matches.length, 1);
  assert.deepEqual(JSON.parse(search.body).results, [{ channel: info.channel, title: matches[0].title }]);
});

test('redirects and empty or missing resources have the specified outcomes', () => {
  assert.equal(byId.get('missing').status, 404);
  assert.ok(JSON.parse(byId.get('missing').body).error);
  assert.equal(byId.get('empty').status, 204);
  assert.equal(byId.get('empty').body.length, 0);
  assert.equal(byId.get('next').status, 302);
  assert.equal(byId.get('next').extra.Location, byId.get('channels').path);
});

test('each of the three playlists points to exactly five original transport stream files', async () => {
  const { channels } = JSON.parse(byId.get('channels').body);
  assert.deepEqual(channels.map(c => [c.id, c.name]), [
    ['ridge', 'Alpine Dusk'], ['tide', 'Ocean Drift'], ['orbit', 'Polar Night'],
  ]);
  for (const { id, playlist, poster } of channels) {
    const base = '/sample/' + id + '/';
    assert.equal(playlist, base + 'index.m3u8');
    assert.equal(poster, base + 'poster.jpg');
    assert.equal(byPath.get(poster).type, 'image/jpeg');
    assert.equal(byPath.get(playlist).type, 'application/vnd.apple.mpegurl');
    const lines = byPath.get(playlist).body.toString().trim().split(/\r?\n/);
    assert.equal(lines[0], '#EXTM3U');
    assert.equal(lines.at(-1), '#EXT-X-ENDLIST');
    const segments = lines.filter(line => line && !line.startsWith('#'));
    assert.deepEqual(segments, ['part00.ts', 'part01.ts', 'part02.ts', 'part03.ts', 'part04.ts']);
    for (const segment of segments) {
      const chunk = byPath.get(base + segment);
      assert.equal(chunk.type, 'video/mp2t');
      assert.equal(chunk.body.length % 188, 0);
      assert.equal(chunk.body[0], 0x47);
    }
    for (const file of ['index.m3u8', 'poster.jpg', ...segments]) {
      const original = await readFile(new URL('../../browser-prototype/demo/' + id + '/' + file, import.meta.url));
      const response = byPath.get(base + file);
      assert.equal(response.status, 200);
      assert.ok(response.body.equals(original), response.path);
    }
  }
});
