import { createHash, randomBytes } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FeedError, fetchPublic, readManifest, rewriteManifest } from './feeds.mjs';

const HLS = 'application/vnd.apple.mpegurl';
const SEGMENT_LIMIT = 64 * 1024 * 1024;
const MEDIA_TYPES = new Set([
  'video/mp2t', 'video/mp4', 'audio/mp4', 'audio/aac', 'audio/mpeg', 'text/vtt',
  'video/iso.segment', 'audio/iso.segment', 'application/octet-stream',
]);

export const demos = [
  ['ridge', 'Alpine Dusk', 'Mountains'],
  ['tide', 'Ocean Drift', 'Coast'],
  ['orbit', 'Polar Night', 'Aurora'],
].map(([id, name, group]) => ({
  id, name, group, demo: true, path: '/demo/' + id + '/index.m3u8',
  poster: '/demo/' + id + '/poster.jpg',
}));

export function magPlaylist(origin, channels) {
  const lines = ['#EXTM3U'];
  for (const channel of channels) {
    lines.push('#EXTINF:0,' + channel.name.replace(/[\r\n\x00-\x1f]/g, ' '), 'ffmpeg ' + origin + channel.path);
  }
  return lines.join('\r\n') + '\r\n';
}

// Keep URLs inside the process. Only the imported playlist and references from
// its manifests may create routes. Never take a destination URL from a player.
export function makeLibrary(entries = [], fetcher = fetchPublic) {
  const roots = new Map();
  const resources = new Map();
  const salt = randomBytes(32);
  const token = (kind, url) => createHash('sha256').update(salt).update(kind).update(url).digest('hex').slice(0, 32);
  const channels = entries.map(({ name, group, url }) => {
    const id = token('root', url);
    const path = '/play/' + id + '.m3u8';
    roots.set(path, { url, kind: 'playlist' });
    return { id, name, group, demo: false, path };
  });
  const route = (url, kind) => {
    const path = '/play/' + token(kind, url) + (kind === 'playlist' ? '.m3u8' : '.bin');
    resources.delete(path);
    resources.set(path, { url, kind });
    if (resources.size > 24000) resources.delete(resources.keys().next().value);
    // Relative to the current manifest. This preserves the device's private path.
    return path.slice('/play/'.length);
  };

  async function play(path, req, res) {
    const item = roots.get(path) ?? resources.get(path);
    if (!item) return res.writeHead(404).end();
    const isPlaylist = item.kind === 'playlist';
    const range = isPlaylist ? undefined : req.headers.range;
    if (range && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)) {
      return res.writeHead(416).end();
    }
    const abort = new AbortController();
    res.once('close', () => abort.abort());
    const upstream = await fetcher(item.url, { signal: abort.signal, range });
    const { stream, status, headers, url } = upstream;
    try {
      if (status !== 200 && !(status === 206 && !isPlaylist && range)) {
        throw new FeedError('The source did not return a playable stream.');
      }
      if (isPlaylist) {
        const manifest = rewriteManifest(await readManifest(stream), url, route);
        res.writeHead(200, { 'Content-Type': HLS }).end(manifest);
        return;
      }
      const mime = (headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
      const size = headers['content-length'];
      if (!MEDIA_TYPES.has(mime) || Number(size) > SEGMENT_LIMIT) {
        throw new FeedError('Unsupported media segment.');
      }
      res.setHeader('Content-Type', mime);
      if (size && /^\d+$/.test(size)) res.setHeader('Content-Length', size);
      if (/^bytes \d+-\d+\/(?:\d+|\*)$/.test(headers['content-range'])) {
        res.setHeader('Content-Range', headers['content-range']);
      }
      if (headers['accept-ranges'] === 'bytes') res.setHeader('Accept-Ranges', 'bytes');
      res.statusCode = status;
      let bytes = 0;
      await pipeline(stream, new Transform({
        transform(chunk, encoding, done) {
          bytes += chunk.length;
          if (bytes > SEGMENT_LIMIT) return done(new Error('Segment limit exceeded.'));
          done(null, chunk);
        },
      }), res);
    } finally {
      stream.destroy();
    }
  }
  return { channels: [...channels, ...demos], play };
}
