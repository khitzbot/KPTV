import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { livePlaylist } from '../live.mjs';

const channels = ['ridge', 'tide', 'orbit'];
const root = new URL('../../browser-prototype/demo/', import.meta.url);

function view(id, ms) {
  const lines = livePlaylist(id, ms).trimEnd().split('\n');
  assert.equal(lines[0], '#EXTM3U');
  assert.ok(lines.includes('#EXT-X-TARGETDURATION:2'));
  assert.ok(!lines.includes('#EXT-X-ENDLIST'));
  assert.ok(!lines.some(line => line.startsWith('#EXT-X-PLAYLIST-TYPE:')));
  const tag = name => Number(lines.find(line => line.startsWith(name + ':')).split(':')[1]);
  const first = tag('#EXT-X-MEDIA-SEQUENCE');
  let epoch = tag('#EXT-X-DISCONTINUITY-SEQUENCE');
  const entries = [];
  for (const [i, line] of lines.entries()) {
    if (line === '#EXT-X-DISCONTINUITY') epoch++;
    if (line.startsWith('#')) continue;
    assert.equal(lines[i - 1], '#EXTINF:2.000000,');
    const n = first + entries.length;
    assert.equal(line, '/sample/' + id + '/part0' + (n % 5) + '.ts?v=' + n);
    assert.equal(epoch, Math.floor(n / 5));
    entries.push({ n, epoch, line });
  }
  assert.equal(entries.length, 6);
  return entries;
}

test('all channels start full and advance exactly at the two-second boundary', () => {
  for (const id of channels) {
    const start = view(id, 0);
    assert.deepEqual(start.map(s => s.n), [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(view(id, 1999.999), start);
    assert.deepEqual(view(id, 2000).map(s => s.n), [1, 2, 3, 4, 5, 6]);
    assert.equal(view(id, 86400000)[0].n, 43200);
  }
});

test('shared entries keep both sequence numbers and URLs when a loop rolls off the window', () => {
  for (const id of channels) {
    let previous = view(id, 0);
    for (let n = 1; n <= 23; n++) {
      const current = view(id, n * 2000);
      assert.equal(current[0].n, n);
      assert.deepEqual(previous.slice(1), current.slice(0, -1));
      assert.equal(current[5].epoch, current[0].epoch + 1);
      previous = current;
    }
  }
});

test('the live generator accepts only known clips and a finite non-negative clock', () => {
  for (const id of ['other', 'Ridge', '', null]) assert.throws(() => livePlaylist(id, 0), RangeError);
  for (const ms of [-1, NaN, Infinity, undefined, '0', 2 ** 53]) {
    assert.throws(() => livePlaylist('ridge', ms), RangeError);
  }
});

test('each original VOD manifest declares five independent two-second segments', async () => {
  for (const id of channels) {
    const text = await readFile(new URL(id + '/index.m3u8', root), 'utf8');
    assert.match(text, /^#EXT-X-INDEPENDENT-SEGMENTS$/m);
    const durations = Array.from(text.matchAll(/^#EXTINF:([\d.]+),/gm), m => Number(m[1]));
    assert.deepEqual(durations, [2, 2, 2, 2, 2]);
  }
});

test('all 15 original video segments have two seconds of frames and contiguous source timestamps', t => {
  for (const id of channels) {
    let start;
    for (let n = 0; n < 5; n++) {
      const file = fileURLToPath(new URL(id + '/part0' + n + '.ts', root));
      let result;
      try {
        result = execFileSync('ffprobe', [
          '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=start_time,duration',
          '-of', 'json', file,
        ], { encoding: 'utf8', windowsHide: true });
      } catch (error) {
        if (error.code === 'ENOENT') return t.skip('Install FFprobe to verify actual video timestamps');
        throw error;
      }
      const stream = JSON.parse(result).streams[0];
      if (n === 0) start = Number(stream.start_time);
      assert.equal(Number(stream.duration), 2);
      assert.ok(Math.abs(Number(stream.start_time) - (start + 2 * n)) < 0.00001);
    }
  }
});
