import { createHash } from 'node:crypto';
import { once } from 'node:events';

export const LOOPBACK = '127.0.0.1';
export const keyOf = ({method, path}) => method + ' ' + path;
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export async function openLocal(server, port) {
  server.listen(port, LOOPBACK);
  await once(server, 'listening');
  return server.address().port;
}

export function isLocal(req) {
  const port = req.socket.localPort;
  return req.socket.remoteAddress === LOOPBACK && req.headers.host === LOOPBACK + ':' + port;
}

// Only fixed, anonymous catalogue messages have a representation on the
// worker channel. The HTTP connection and browser state stay outside it.
export function sampleHeaders(item, instrumented) {
  const headers = {};
  if (item.method === 'POST') {
    headers['content-type'] = 'application/json; charset=utf-8';
    headers['content-length'] = String(item.request.length);
  }
  if (instrumented) headers['x-sample-case'] = item.id;
  return headers;
}

export async function readSample(req, index) {
  const item = index.get(req.method + ' ' + req.url);
  if (!item || req.headers.authorization || req.headers.cookie || req.headers['transfer-encoding']) return null;
  const measured = req.headers['x-sample-case'] !== undefined;
  const headers = sampleHeaders(item, measured);
  if (Number(req.headers['content-length'] ?? 0) !== item.request.length) return null;
  for (const k of Object.keys(headers)) {
    if (req.headers[k] !== headers[k]) return null;
    headers[k] = req.headers[k];
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (!body.equals(item.request)) return null;
  return {method:req.method, path:req.url, headers, body};
}

export function replyFor(item) {
  return {
    status:item.status,
    headers:{
      'Content-Type':item.type,
      'Content-Length':String(item.body.length),
      'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff',
      'Cross-Origin-Resource-Policy':'same-origin',
      ...item.extra,
    },
    body:item.body,
  };
}

export function sendReply(res, reply) {
  res.sendDate = false;
  res.writeHead(reply.status, reply.headers);
  res.end(reply.body);
}

export function rejectSample(res) {
  res.writeHead(404, {'Content-Type':'text/plain','Connection':'close'}).end('No such local sample.');
}

// Digest the fields in a deterministic order plus the original body bytes.
// The independent verifier additionally compares complete HTTP response bytes.
export function fingerprint(packet) {
  const descriptor = Object.hasOwn(packet,'status')
    ? [packet.status,packet.headers] : [packet.method,packet.path,packet.headers];
  return createHash('sha256').update(JSON.stringify(descriptor)).update('\n').update(packet.body).digest('hex');
}
