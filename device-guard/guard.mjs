import { createServer } from 'node:https';
import { randomUUID } from 'node:crypto';

// A registry snapshot comes exclusively from the operator. Replacing a bad
// snapshot clears previous grants, so stale permissions won't remain in effect.
export class Registry {
  #entries = new Map();
  replace(records) {
    this.#entries.clear();
    const entries = new Map();
    const devices = new Set();
    if (!Array.isArray(records)) throw new TypeError('Expected device registrations.');
    const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
    for (const row of records) {
      const { fingerprint256, accountId, deviceId, status } = row;
      if (typeof fingerprint256 !== 'string' || !/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(fingerprint256)
          || !validId(accountId) || !validId(deviceId) || !['active','revoked','disabled'].includes(status)
          || devices.has(deviceId) || entries.has(fingerprint256)) {
        throw new TypeError('Invalid or ambiguous device registration.');
      }
      entries.set(fingerprint256, {status, principal: Object.freeze({ accountId, deviceId })});
      devices.add(deviceId);
    }
    this.#entries = entries;
  }

  authorize(socket) {
    if (!socket.encrypted || socket.authorized !== true) return {reason:'untrusted'};
    const cert = socket.getPeerX509Certificate();
    if (!cert || cert.ca) return {reason:'missing_leaf'};
    const now = Date.now();
    if (!(Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo))) return {reason:'invalid_time'};
    const entry = this.#entries.get(cert.fingerprint256);
    if (!entry) return {reason:'not_registered'};
    if (entry.status !== 'active') return {reason:entry.status};
    return {reason:'registered', principal:entry.principal};
  }
}

// This is an operator-side HTTPS server, with no forwarding. The application
// must use the supplied principal for subsequent per-resource authorization.
export function protectedServer({key, cert, deviceCA, registry, audit, handler}) {
  if (!key || !cert || !deviceCA || !(registry instanceof Registry) ||
      typeof audit !== 'function' || typeof handler !== 'function') {
    throw new TypeError('Server credentials, device CA, registry, audit and handler are required.');
  }
  async function record(outcome) {
    await audit({at:new Date().toISOString(), eventId:randomUUID(), outcome});
  }
  const server = createServer({
    key, cert, ca:deviceCA, requestCert:true, rejectUnauthorized:true,
    minVersion:'TLSv1.2', maxHeaderSize:16384, headersTimeout:10000,
    requestTimeout:30000, keepAliveTimeout:5000,
  }, async (request, response) => {
    response.setHeader('Cache-Control','no-store');
    try {
      const result = registry.authorize(request.socket);
      await record(result.reason);
      if (!result.principal) return response.writeHead(403).end();
      await handler(request, response, result.principal);
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(503).end();
    }
  });
  server.on('tlsClientError', () => {
    // No request or certificate information in handshake-failure events.
    record('tls_rejected').catch(() => {});
  });
  return server;
}
