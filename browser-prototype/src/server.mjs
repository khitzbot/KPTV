import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ipaddr from 'ipaddr.js';
import { FeedError, importFeed } from './feeds.mjs';
import { makeLibrary, magPlaylist } from './relay.mjs';

const files = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript'],
  '/app.css': ['public/app.css', 'text/css'],
  '/mark.svg': ['public/mark.svg', 'image/svg+xml'],
  '/hls.js': ['node_modules/hls.js/dist/hls.min.js', 'text/javascript'],
  '/manrope.woff2': ['node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2', 'font/woff2'],
};
const mediaTypes = { jpg: 'image/jpeg', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t' };
const isPrivate = ip => typeof ip === 'string' && isIPv4(ip) && ipaddr.parse(ip).range() === 'private';
const adapters = () => Object.values(networkInterfaces()).flat().filter(d => !d.internal && isPrivate(d.address));
const json = (res, obj, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj));

async function readJSON(req) {
  if (req.headers['content-type'] !== 'application/json') throw new FeedError('Expected a JSON request.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new FeedError('Playlist is too large. Limit the file to 2 MiB.');
    chunks.push(chunk);
  }
  try {
    const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch {}
  throw new FeedError('Invalid input.');
}

async function sendFile(res, file, mime) {
  const data = await readFile(new URL('../' + file, import.meta.url));
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': data.length }).end(data);
}

function listen(server, ip, port) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new FeedError('Could not start the listener. Verify the network address and port.'));
    server.once('error', fail);
    server.listen(port, ip, () => {
      server.off('error', fail);
      resolve(server.address().port);
    });
  });
}

export function validPair(local, box, available = adapters()) {
  const nic = available.find(a => a.address === local);
  if (!nic || !isPrivate(box) || !isPrivate(local) || available.some(a => a.address === box)) return false;
  const asInt = ip => ip.split('.').reduce((n, b) => (n << 8) | Number(b), 0);
  const host = asInt(box), mask = asInt(nic.netmask);
  return (host & mask) === (asInt(local) & mask) && (host & ~mask) !== 0 && (host & ~mask) !== ~mask;
}

// Private, local launcher preference. The server never fetches this URL.
export async function providerHome(file = new URL('../private/provider.json', import.meta.url)) {
  let value;
  try { value = JSON.parse(await readFile(file, 'utf8')).homepage; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const u = URL.parse(value);
  if (!u || !['https:', 'http:'].includes(u.protocol) || u.username || u.password ||
      u.pathname !== '/' || u.search || u.hash) throw new Error('Expected a provider homepage.');
  return u.origin + '/';
}

export async function start({ port = 8793, fetcher, homepage = null } = {}) {
  let library = makeLibrary([], fetcher);
  let pairing = null;
  let changing = false;
  const unpair = () => {
    if (!pairing) return;
    pairing.server.close();
    pairing.server.closeAllConnections();
    pairing = null;
  };
  const state = () => ({
    homepage,
    channels: library.channels,
    adapters: adapters().map(a => a.address),
    box: pairing && { address: pairing.box, url: pairing.origin + '/mag.m3u' },
  });
  const guard = (lan = false) => createServer({ maxHeaderSize: 16384 }, async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'");
    try {
      let path = req.url;
      const deny = () => res.writeHead(403).end();
      if (lan) {
        if (!pairing || req.socket.remoteAddress !== pairing.box || req.headers.host !== pairing.host ||
            !path.startsWith(pairing.prefix + '/') || !['GET','HEAD'].includes(req.method)) return deny();
        path = path.slice(pairing.prefix.length);
        if (path === '/mag.m3u') {
          return res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8' })
            .end(magPlaylist(pairing.origin, library.channels));
        }
      } else {
        const host = req.headers.host;
        if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) return deny();
        if (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) {
          // A direct navigation to the player is harmless. Subrequests stay local.
          if (req.method !== 'GET' || path !== '/' || req.headers['sec-fetch-mode'] !== 'navigate') return deny();
        }
        if (req.method === 'POST') {
          if (req.headers.origin !== 'http://' + host) return deny();
          if (changing) return json(res, { error: 'Another change is still in progress.' }, 409);
          changing = true;
          try {
            const body = await readJSON(req);
            if (path === '/api/import') {
              if (pairing) throw new FeedError('Stop MAG sharing before changing playlists.');
              const { text, name, url } = body;
              if (![text,name,url].every(x => x === undefined || typeof x === 'string') ||
                  Boolean(text) === Boolean(url)) throw new FeedError('Choose one file or provide an HTTPS link.');
              const { channels, skipped } = await importFeed({ text, url, name }, fetcher);
              if (!channels.length) throw new FeedError('No compatible HTTPS channels were found.');
              library = makeLibrary(channels, fetcher);
              return json(res, { ...state(), skipped });
            }
            if (path === '/api/clear') {
              unpair();
              library = makeLibrary([], fetcher);
            } else if (path === '/api/share') {
              const { local, box } = body;
              if (pairing || !validPair(local, box)) throw new FeedError('Use the MAG’s private IPv4 address on the selected local network.');
              const prefix = '/' + randomBytes(12).toString('hex');
              const server = guard(true);
              await listen(server, local, port);
              const host = local + ':' + port;
              pairing = { server, host, box, prefix, origin: 'http://' + host + prefix };
            } else if (path === '/api/unshare') {
              unpair();
            } else return res.writeHead(404).end();
            return json(res, state());
          } finally { changing = false; }
        }
        if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
        if (path === '/api/library') return json(res, state());
        if (Object.hasOwn(files, path)) return await sendFile(res, ...files[path]);
      }
      if (/^\/demo\/(?:ridge|tide|orbit)\/(?:poster\.jpg|index\.m3u8|[\w-]+\.ts)$/.test(path)) {
        return await sendFile(res, path.slice(1), mediaTypes[path.split('.').at(-1)]);
      }
      if (path.startsWith('/play/')) return await library.play(path, req, res);
      res.writeHead(404).end();
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error.code === 'ENOENT') return res.writeHead(404).end();
      if (error instanceof FeedError) return json(res, { error: error.message }, req.method === 'POST' ? 400 : 502);
      json(res, { error: 'Could not read this source. Check the playlist or stream.' }, 502);
    }
  });
  const server = guard();
  port = await listen(server, '127.0.0.1', port);
  return {
    url: 'http://127.0.0.1:' + port,
    close() {
      unpair();
      server.close();
      server.closeAllConnections();
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.RELAY_PORT || 8793);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Use a port from 1024 to 65535.');
  providerHome().then(homepage => start({ port, homepage }))
    .then(({ url }) => console.log('Relay TV is available at ' + url + '\nPress Ctrl+C to stop.'))
    .catch(() => { console.error('Check private/provider.json and whether port ' + port + ' is available.'); process.exitCode = 1; });
}
