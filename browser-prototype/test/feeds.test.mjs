import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import dns from 'node:dns';
import https from 'node:https';
import { FeedError, fetchPublic, importFeed, readManifest, rewriteManifest } from '../src/feeds.mjs';

const origin = 'https://video.example.com/tv/start.m3u8';
const stream = '#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:4.5,\npart.ts\n#EXT-X-ENDLIST';
const fixture = (text, url = origin) => async () => ({
  status: 200, url, headers: {}, stream: Readable.from([text]),
});

test('catalog import resolves relative URLs against the final location and keeps MAG channel names', async () => {
  const text = [
    '\uFEFF#EXTM3U',
    '#EXTINF:0 group-title="Nature, Travel",Nature, HD',
    'ffmpeg ../live/test.m3u8',
    '#EXTINF:-1 tvg-name="Radio",',
    'https://audio.example.com/live',
    '#EXTINF:0,duplicate', '../live/test.m3u8',
    '#EXTINF:0,non-HTTPS', 'http://video.example.com/old.m3u8',
    '#EXTINF:-1,local', 'https://192.168.1.100/list',
    '#EXTINF:0,incompatible', 'program.mpd',
  ].join('\r\n');
  const result = await importFeed({ url: 'https://example.com/catalog' }, fixture(text));
  assert.deepEqual(result, {
    channels: [
      { name: 'Nature, HD', group: 'Nature, Travel', url: 'https://video.example.com/live/test.m3u8' },
      { name: 'Radio', group: 'Other', url: 'https://audio.example.com/live' },
    ], skipped: 4,
  });
});

test('uploaded M3U needs absolute URLs and is limited to 2000 channels', async () => {
  let text = '#EXTM3U\n#EXTINF:0,No base\nstream.m3u8\n';
  for (let id = 0; id < 2001; id++) text += '#EXTINF:0,Item\n' + origin + '?id=' + id + '\n';
  const { channels, skipped } = await importFeed({ text }, () => assert.fail('unexpected fetch'));
  assert.equal(channels.length, 2000);
  assert.equal(skipped, 2);
  await assert.rejects(importFeed({ text: '<html>not a playlist</html>' }), FeedError);
});

test('single HLS entry keeps the original URL and validates its manifest', async () => {
  const url = 'https://example.com/channel';
  assert.deepEqual(await importFeed({ url, name: '  Alpine ' }, fixture(stream)), {
    channels: [{ name: 'Alpine', group: 'Other', url }], skipped: 0,
  });
  await assert.rejects(importFeed({ text: stream }), /HTTPS URL/);
  await assert.rejects(importFeed({ url: {} }), FeedError);
  await assert.rejects(importFeed({ url }, fixture(stream.replace('part.ts', 'https://127.1/x'))), FeedError);
  await assert.rejects(importFeed({ url }, async () => { throw new Error(url); }),
    error => error instanceof FeedError && !error.message.includes(url));
});

test('master playlist rewrites variants, alternate audio and I-frame playlists', () => {
  const calls = [];
  const output = rewriteManifest([
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="main",NAME="English, stereo",URI="../audio/list.m3u8"',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=97000,URI="frames.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=567890,CODECS="avc1.42001f,mp4a.40.2",AUDIO="main"',
    'https://cdn.example.com/video/index.m3u8?variant=720',
  ].join('\n'), origin, (...args) => 'r' + calls.push(args));
  assert.deepEqual(calls, [
    ['https://video.example.com/audio/list.m3u8', 'playlist'],
    ['https://video.example.com/tv/frames.m3u8', 'playlist'],
    ['https://cdn.example.com/video/index.m3u8?variant=720', 'playlist'],
  ]);
  assert.match(output, /URI="r1"/);
  assert.match(output, /URI="r2"/);
  assert.match(output, /\nr3\n$/);
  assert.doesNotMatch(output, /https|example|variant=/);
});

test('segments and initialization paths are rewritten, byte ranges retained, comments and titles removed', () => {
  const calls = [];
  const output = rewriteManifest([
    '#EXTM3U', '# https://example.com/private', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:10',
    '#EXT-X-MAP:URI="init.mp4?ref=1",BYTERANGE="100@0"',
    '#EXT-X-KEY:METHOD=NONE', '#EXTINF:9.5,https://example.com/info', '#EXT-X-BYTERANGE:100@100',
    'video.mp4', '#EXT-X-ENDLIST',
  ].join('\n'), origin, (...args) => 'r' + calls.push(args));
  assert.deepEqual(calls, [
    ['https://video.example.com/tv/init.mp4?ref=1', 'segment'],
    ['https://video.example.com/tv/video.mp4', 'segment'],
  ]);
  assert.match(output, /URI="r1",BYTERANGE="100@0"/);
  assert.match(output, /#EXT-X-BYTERANGE:100@100\nr2/);
  assert.doesNotMatch(output, /https|example|ref=/);
});

test('refuses encrypted, low-latency, ambiguous and unknown resource declarations', () => {
  for (const tag of [
    '#EXT-X-KEY:METHOD=AES-128,URI="key"', '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="key"',
    '#EXT-X-PART:DURATION=.5,URI="part.m4s"', '#EXT-X-SERVER-CONTROL:CAN-BLOCK-RELOAD=YES',
    '#EXT-X-SESSION-DATA:DATA-ID="name",URI="data.json"', '#EXT-X-MAP:URI="a",URI="b"',
    '#EXT-X-UNSUPPORTED:URI="missing"', '#EXT-X-MEDIA:TYPE=AUDIO,SERVER-URI="audio"',
    '#EXT-X-MEDIA:TYPE=AUDIO,NAME="https://example.com/restricted"',
    '#EXT-X-MAP:URI="data:invalid"', '#EXT-X-MAP:URI="https://[::1]/"',
  ]) {
    assert.throws(() => rewriteManifest(stream.replace('#EXTINF:', tag + '\n#EXTINF:'), origin, () => 'r'), FeedError);
  }
  assert.throws(() => rewriteManifest('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1', origin, () => 'r'), FeedError);
  const mixed = stream + '\n#EXT-X-STREAM-INF:BANDWIDTH=100\nvariant.m3u8';
  assert.throws(() => rewriteManifest(mixed, origin, () => 'r'), FeedError);
});

test('UTF-8 decoding handles split characters, malformed input and the 2 MiB cap', async () => {
  const bytes = Buffer.from('TV π');
  assert.equal(await readManifest(Readable.from([bytes.subarray(0, 4), bytes.subarray(4)])), 'TV π');
  await assert.rejects(readManifest(Readable.from([Buffer.from([0xff])])), FeedError);
  await assert.rejects(readManifest(Readable.from([Buffer.alloc(2 * 1024 * 1024), 'x'])), /2 MiB/);
  await assert.rejects(importFeed({ text: '#EXTM3U\n' + 'é'.repeat(1024 * 1024) }), /2 MiB/);
});

test('private, reserved or non-HTTPS destinations fail before any connection', async t => {
  const request = t.mock.method(https, 'get', () => { throw new Error('unexpected connection'); });
  for (const url of [
    'http://example.com/', 'https://example.com:444/', 'https://user@example.com/',
    'file:///playlist.m3u', 'https://localhost./', 'https://device.local/',
    'https://0x7f000001/', 'https://10.1.1.1/', 'https://172.16.1.1/',
    'https://192.0.2.1/', 'https://169.254.1.1/', 'https://100.64.0.1/',
    'https://[::ffff:127.0.0.1]/', 'https://[2001:db8::1]/', 'https://[fc00::1]/',
  ]) {
    await assert.rejects(fetchPublic(url), error => error instanceof FeedError && !error.message.includes(url));
  }
  await assert.rejects(fetchPublic(origin, { range: 'bytes=0-10,11-12' }), FeedError);
  assert.equal(request.mock.callCount(), 0);
});

// Model the HTTPS socket's lookup callback without opening any sockets.
function mockTransport(t, answers, replies) {
  const requests = [];
  t.mock.method(dns, 'lookup', (_host, options, done) => {
    assert.equal(options.all, true);
    done(null, answers);
  });
  t.mock.method(https, 'get', (target, options, respond) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    queueMicrotask(() => {
      options.lookup(target.hostname, { all: true }, (error, records) => {
        if (error) return req.emit('error', error);
        requests.push({ url: target.href, records, headers: options.headers });
        const response = Object.assign(Readable.from([stream]), replies.shift());
        respond(response);
      });
    });
    return req;
  });
  return requests;
}
const publicAnswer = { address: '93.184.216.34', family: 4 };

test('mixed public and local DNS results are rejected as a set', async t => {
  const requests = mockTransport(t, [publicAnswer, { address: '192.168.1.2', family: 4 }], []);
  await assert.rejects(fetchPublic(origin), FeedError);
  assert.deepEqual(requests, []);
});

test('each redirect is validated before reuse', async t => {
  const requests = mockTransport(t, [publicAnswer], [{ statusCode: 302, headers: { location: 'https://[::1]/' } }]);
  await assert.rejects(fetchPublic(origin), FeedError);
  assert.equal(requests.length, 1);
});

test('redirect loops stop after four hops', async t => {
  const redirects = Array(5).fill({ statusCode: 302, headers: { location: '/loop' } });
  const requests = mockTransport(t, [publicAnswer], redirects);
  await assert.rejects(fetchPublic(origin), /redirected too many times/);
  assert.equal(requests.length, 5);
});

test('safe redirects use vetted addresses and only explicitly permitted headers', async t => {
  const requests = mockTransport(t, [publicAnswer], [
    { statusCode: 307, headers: { location: '../next', 'set-cookie': ['ignored'] } },
    { statusCode: 206, headers: { 'content-type': 'video/mp2t' } },
  ]);
  const { status, url, headers, stream: body } = await fetchPublic(origin, { range: 'bytes=0-10', cookie: 'ignored' });
  assert.equal(status, 206);
  assert.equal(url, 'https://video.example.com/next');
  assert.equal(headers['content-type'], 'video/mp2t');
  assert.equal(await readManifest(body), stream);
  assert.equal(requests.length, 2);
  for (const sent of requests) {
    assert.deepEqual(sent.records, [publicAnswer]);
    assert.deepEqual(sent.headers, { range: 'bytes=0-10', 'accept-encoding': 'identity' });
  }
});
