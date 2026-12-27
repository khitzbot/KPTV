import { readFile } from 'node:fs/promises';

const mediaRoot = new URL('../browser-prototype/demo/', import.meta.url);
const json = 'application/json; charset=utf-8';
const channels = [
  ['ridge', 'Alpine Dusk'],
  ['tide', 'Ocean Drift'],
  ['orbit', 'Polar Night'],
].map(([id, name]) => ({
  id, name,
  playlist: '/sample/' + id + '/index.m3u8',
  poster: '/sample/' + id + '/poster.jpg',
}));

// Files are enumerated here. Neither file names nor file paths come from clients.
const assets = [
  ['playlist', 'index.m3u8', 'application/vnd.apple.mpegurl', 'HLS playlist'],
  ['poster', 'poster.jpg', 'image/jpeg', 'Poster'],
  ...Array.from({ length: 5 }, (_, n) => [
    'part0' + n, 'part0' + n + '.ts', 'video/mp2t', 'Segment ' + (n + 1),
  ]),
];

const encode = data => Buffer.from(JSON.stringify(data) + '\n');

export async function createCatalog() {
  const fixtures = [];
  const add = (id, label, path, body, options = {}) => {
    fixtures.push({
      id, label, method: 'GET', path, request: Buffer.alloc(0),
      status: 200, type: json, body, ...options,
    });
  };
  add('channels', 'Channel list', '/sample/channels', encode({ channels }));
  add('guide', 'Program guide', '/sample/guide?channel=ridge&day=1&tag=HD%20TV&tag=Nature', encode({
    channel: 'ridge',
    day: 1,
    tags: ['HD TV', 'Nature'],
    programs: [
      { title: 'Alpine Dusk — Crépuscule', start: '18:00', durationSeconds: 10 },
      { title: 'Alpine Dusk — 夕暮れ', start: '18:00:10', durationSeconds: 10 },
    ],
  }));
  // Preserve the exact UTF-8 bytes, CRLF line endings and whitespace for comparison.
  add('search', 'Program search', '/sample/search', encode({
    results: [{ channel: 'ridge', title: 'Alpine Dusk — Crépuscule' }],
  }), {
    method: 'POST',
    request: Buffer.from('{\r\n  "query" : "Crépuscule",\r\n  "limit" : 1\r\n}\r\n'),
  });
  add('missing', 'Unavailable channel', '/sample/unavailable',
    encode({ error: 'Channel unavailable' }), { status: 404 });
  add('empty', 'No content', '/sample/empty', Buffer.alloc(0), { status: 204 });
  add('next', 'Redirect to channels', '/sample/next', Buffer.alloc(0),
    { status: 302, extra: { Location: '/sample/channels' } });

  for (const { id, name } of channels) {
    for (const [suffix, file, type, label] of assets) {
      const relative = id + '/' + file;
      const bytes = await readFile(new URL(relative, mediaRoot));
      add(id + '-' + suffix, name + ' · ' + label, '/sample/' + relative, bytes, { type });
    }
  }
  return fixtures;
}
