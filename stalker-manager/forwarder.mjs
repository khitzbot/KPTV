import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  extractMacFromRequest,
  formatMacValue,
  listNetworkInterfaces,
  removeCookieMac,
  setCookieMac,
} from './config.mjs';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

const MAX_LOG_ENTRIES = 120;
const MAX_REWRITE_BYTES = 4 * 1024 * 1024;

function normalizeIp(address) {
  if (!address) return '';
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function isRewritableContentType(contentType = '') {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  return [
    'application/json',
    'text/json',
    'text/plain',
    'text/html',
    'application/javascript',
    'text/javascript',
    'application/vnd.apple.mpegurl',
    'application/x-mpegurl',
    'audio/mpegurl',
  ].includes(mime);
}

function isPreviewableContentType(contentType = '') {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  return mime.startsWith('text/') || mime.includes('json') || mime.includes('mpegurl') || mime.includes('xml');
}

function readRequestBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body exceeded 10 MiB limit.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function buildListenUrls(bindHost, port, portalPath) {
  const cleanPortal = portalPath.startsWith('/') ? portalPath : '/' + portalPath;
  const hosts = [];
  if (bindHost === '0.0.0.0') {
    hosts.push('127.0.0.1');
    for (const nic of listNetworkInterfaces()) {
      if (!nic.internal && nic.address !== '0.0.0.0') hosts.push(nic.address);
    }
  } else {
    hosts.push(bindHost);
  }
  return hosts.map(host => ({
    host,
    rootUrl: `http://${host}:${port}`,
    portalUrl: `http://${host}:${port}${cleanPortal}`,
  }));
}

export function resolveEffectiveSource(cfg, mockStatus) {
  if (cfg.source.mode === 'mock') {
    const origin = mockStatus?.origin || `http://${cfg.mockSource.host}:${cfg.mockSource.port}`;
    return {
      mode: 'mock',
      origin,
      url: origin,
      available: Boolean(mockStatus?.running),
    };
  }
  const parsed = new URL(cfg.source.url);
  return {
    mode: 'custom',
    origin: parsed.origin,
    url: parsed.href.replace(/\/+$/, ''),
    available: true,
  };
}

export function applyMacPolicy(incomingMacInfo, cfg) {
  const { mode, activeMac, uppercase } = cfg.mac;
  const clientMac = incomingMacInfo.mac;

  if (mode === 'override') {
    const target = formatMacValue(activeMac, { uppercase, urlEncode: false });
    return {
      forwardedMac: target,
      action: clientMac && clientMac.toUpperCase() === target.toUpperCase() ? 'matched_override' : 'overridden',
    };
  }
  if (mode === 'fallback') {
    if (clientMac) {
      return {
        forwardedMac: formatMacValue(clientMac, { uppercase, urlEncode: false }),
        action: 'passthrough',
      };
    }
    const target = formatMacValue(activeMac, { uppercase, urlEncode: false });
    return {
      forwardedMac: target,
      action: 'injected',
    };
  }
  // passthrough
  if (clientMac) {
    return {
      forwardedMac: formatMacValue(clientMac, { uppercase, urlEncode: false }),
      action: 'passthrough',
    };
  }
  return { forwardedMac: null, action: 'none' };
}

function sendLocalJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function createForwarderController(getConfig, getMockStatus, onLog) {
  let server = null;
  let actualHost = null;
  let actualPort = null;
  const logs = [];
  const uniqueMacs = new Set();
  const stats = {
    totalRequests: 0,
    okResponses: 0,
    errorResponses: 0,
    blockedRequests: 0,
    bytesForwarded: 0,
    lastActivity: null,
  };

  function pushLog(entry) {
    logs.unshift(entry);
    if (logs.length > MAX_LOG_ENTRIES) logs.length = MAX_LOG_ENTRIES;
    onLog?.(entry);
  }

  function clearLogs() {
    logs.length = 0;
  }

  function resetStats() {
    stats.totalRequests = 0;
    stats.okResponses = 0;
    stats.errorResponses = 0;
    stats.blockedRequests = 0;
    stats.bytesForwarded = 0;
    stats.lastActivity = null;
    uniqueMacs.clear();
  }

  function proxyUpstream(targetUrl, method, headers, body, cfg) {
    return new Promise((resolve, reject) => {
      const isHttps = targetUrl.protocol === 'https:';
      const transport = isHttps ? httpsRequest : httpRequest;
      const options = {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (isHttps ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method,
        headers,
        timeout: cfg.source.timeoutMs,
      };
      if (isHttps) {
        options.rejectUnauthorized = cfg.source.rejectUnauthorized;
      }

      const upstreamReq = transport(options, upstreamRes => {
        const chunks = [];
        let size = 0;
        const contentType = String(upstreamRes.headers['content-type'] || '');
        const shouldBuffer =
          (cfg.forwarder.rewriteUrls && isRewritableContentType(contentType)) ||
          (cfg.forwarder.logBodies && isPreviewableContentType(contentType));

        if (!shouldBuffer) {
          resolve({ upstreamRes, bufferedBody: null });
          return;
        }

        upstreamRes.on('data', chunk => {
          size += chunk.length;
          if (size <= MAX_REWRITE_BYTES) {
            chunks.push(chunk);
          }
        });
        upstreamRes.on('end', () => {
          resolve({
            upstreamRes,
            bufferedBody: size <= MAX_REWRITE_BYTES ? Buffer.concat(chunks) : null,
          });
        });
        upstreamRes.on('error', reject);
      });

      upstreamReq.on('timeout', () => {
        upstreamReq.destroy(new Error(`Upstream timed out after ${cfg.source.timeoutMs} ms`));
      });
      upstreamReq.on('error', reject);
      if (body && body.length > 0 && !['GET', 'HEAD'].includes(method)) {
        upstreamReq.write(body);
      }
      upstreamReq.end();
    });
  }

  async function handleRequest(req, res) {
    const start = performance.now();
    const cfg = getConfig();
    const clientIp = normalizeIp(req.socket.remoteAddress);
    const forwarderHost = req.headers.host || `${actualHost === '0.0.0.0' ? '127.0.0.1' : actualHost}:${actualPort}`;
    const forwarderOrigin = `http://${forwarderHost}`;
    const incomingUrl = new URL(req.url || '/', forwarderOrigin);
    const incomingMacInfo = extractMacFromRequest(req.headers, incomingUrl.searchParams);

    stats.totalRequests++;
    stats.lastActivity = new Date().toISOString();
    if (incomingMacInfo.mac) uniqueMacs.add(incomingMacInfo.mac);

    const logEntry = {
      id: randomUUID().slice(0, 10),
      timestamp: stats.lastActivity,
      clientIp,
      method: req.method || 'GET',
      incomingPath: incomingUrl.pathname + incomingUrl.search,
      upstreamUrl: null,
      incomingMac: incomingMacInfo.mac || incomingMacInfo.raw || null,
      incomingMacSource: incomingMacInfo.source,
      forwardedMac: null,
      macAction: 'none',
      status: 0,
      durationMs: 0,
      bytesOut: 0,
      error: null,
      requestHeaders: { ...req.headers },
      forwardedHeaders: {},
      responseHeaders: {},
      responsePreview: '',
    };

    try {
      // 1. Optional client IP allowlist
      if (cfg.forwarder.allowedClientIps.length > 0 &&
          !cfg.forwarder.allowedClientIps.includes(clientIp) &&
          clientIp !== '127.0.0.1') {
        stats.blockedRequests++;
        logEntry.status = 403;
        logEntry.macAction = 'ip_blocked';
        logEntry.error = `Client IP ${clientIp} is not in allowedClientIps`;
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        return sendLocalJson(res, 403, { error: 'Client IP not permitted by KPTV forwarder.', clientIp });
      }

      // 2. Optional MAC access control check at forwarder
      if (cfg.mac.enforceAllowedMacs) {
        const candidateMac = incomingMacInfo.mac;
        const profile = candidateMac ? cfg.mac.profiles.find(p => p.mac === candidateMac) : null;
        if (!profile || profile.status !== 'active') {
          stats.blockedRequests++;
          logEntry.status = 403;
          logEntry.macAction = 'blocked';
          logEntry.error = !candidateMac
            ? 'Blocked by forwarder MAC guard: no valid MAC supplied'
            : !profile
              ? `Blocked by forwarder MAC guard: ${candidateMac} is not registered`
              : `Blocked by forwarder MAC guard: ${candidateMac} is ${profile.status}`;
          logEntry.durationMs = Math.round(performance.now() - start);
          pushLog(logEntry);
          return sendLocalJson(res, 403, {
            js: { status: 2, error: logEntry.error },
            error: logEntry.error,
          });
        }
      }

      // 3. Resolve upstream source server
      const source = resolveEffectiveSource(cfg, getMockStatus());
      if (source.mode === 'mock' && !source.available) {
        stats.errorResponses++;
        logEntry.status = 503;
        logEntry.error = 'Built-in Mock Stalker source server is stopped.';
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        return sendLocalJson(res, 503, { error: logEntry.error });
      }

      const targetUrl = new URL(incomingUrl.pathname + incomingUrl.search, source.origin);

      // 4. Apply MAC forwarding policy
      const { forwardedMac, action } = applyMacPolicy(incomingMacInfo, cfg);
      logEntry.forwardedMac = forwardedMac;
      logEntry.macAction = action;

      const outHeaders = {};
      for (const [key, value] of Object.entries(req.headers)) {
        const lower = key.toLowerCase();
        if (HOP_BY_HOP.has(lower) || lower === 'host' || lower === 'content-length') continue;
        if (value !== undefined) outHeaders[lower] = value;
      }

      // Ask upstream for uncompressed payload when rewriting or inspecting text bodies
      if (cfg.forwarder.rewriteUrls || cfg.forwarder.logBodies) {
        outHeaders['accept-encoding'] = 'identity';
      }

      if (cfg.source.userAgent) {
        outHeaders['user-agent'] = cfg.source.userAgent;
      }
      for (const [k, v] of Object.entries(cfg.source.extraHeaders || {})) {
        outHeaders[k.toLowerCase()] = v;
      }

      outHeaders.host = cfg.forwarder.preserveHost ? forwarderHost : targetUrl.host;

      if (forwardedMac) {
        if (cfg.mac.sendInCookie) {
          outHeaders.cookie = setCookieMac(outHeaders.cookie || '', forwardedMac, {
            urlEncode: cfg.mac.urlEncodeCookie,
            uppercase: cfg.mac.uppercase,
          });
        } else if (outHeaders.cookie) {
          const stripped = removeCookieMac(outHeaders.cookie);
          if (stripped) outHeaders.cookie = stripped;
          else delete outHeaders.cookie;
        }

        if (cfg.mac.sendInQuery) {
          targetUrl.searchParams.set('mac', formatMacValue(forwardedMac, {
            uppercase: cfg.mac.uppercase,
            urlEncode: false,
          }));
        }
      } else if (cfg.mac.mode === 'passthrough' && incomingMacInfo.source === 'none') {
        // Leave cookie/query untouched
      }

      if (cfg.mac.addDiagnosticHeader) {
        outHeaders['x-kptv-forwarded-by'] = 'kptv-stalker-forwarder';
        if (incomingMacInfo.mac) outHeaders['x-kptv-client-mac'] = incomingMacInfo.mac;
        if (forwardedMac) outHeaders['x-kptv-forwarded-mac'] = forwardedMac;
      }

      const reqBody = ['GET', 'HEAD'].includes(req.method) ? Buffer.alloc(0) : await readRequestBody(req);
      if (reqBody.length > 0) {
        outHeaders['content-length'] = String(reqBody.length);
      }

      logEntry.upstreamUrl = targetUrl.href;
      logEntry.forwardedHeaders = { ...outHeaders };

      // 5. Execute upstream request
      const { upstreamRes, bufferedBody } = await proxyUpstream(targetUrl, req.method || 'GET', outHeaders, reqBody, cfg);
      const statusCode = upstreamRes.statusCode || 502;
      logEntry.status = statusCode;
      if (statusCode >= 400) stats.errorResponses++;
      else stats.okResponses++;

      const responseHeaders = {};
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        const lower = key.toLowerCase();
        if (HOP_BY_HOP.has(lower)) continue;
        if (value !== undefined) responseHeaders[lower] = value;
      }

      // Rewrite Location header if pointing back to source origin
      if (cfg.forwarder.rewriteUrls && typeof responseHeaders.location === 'string') {
        if (responseHeaders.location.startsWith(source.origin)) {
          responseHeaders.location = forwarderOrigin + responseHeaders.location.slice(source.origin.length);
        }
      }

      if (bufferedBody !== null) {
        let finalBuffer = bufferedBody;
        const contentType = String(responseHeaders['content-type'] || '');
        if (cfg.forwarder.rewriteUrls && isRewritableContentType(contentType)) {
          const text = bufferedBody.toString('utf8');
          const escapedSource = source.origin.replaceAll('/', '\\/');
          const escapedForwarder = forwarderOrigin.replaceAll('/', '\\/');
          const rewritten = text
            .replaceAll(source.origin, forwarderOrigin)
            .replaceAll(escapedSource, escapedForwarder);
          finalBuffer = Buffer.from(rewritten, 'utf8');
        }
        responseHeaders['content-length'] = String(finalBuffer.length);
        delete responseHeaders['content-encoding'];
        logEntry.responseHeaders = { ...responseHeaders };
        logEntry.bytesOut = finalBuffer.length;
        stats.bytesForwarded += finalBuffer.length;

        if (cfg.forwarder.logBodies && isPreviewableContentType(contentType)) {
          logEntry.responsePreview = finalBuffer.toString('utf8').slice(0, 4096);
        }

        res.writeHead(statusCode, responseHeaders);
        res.end(req.method === 'HEAD' ? undefined : finalBuffer);
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        return;
      }

      // Streaming path for binary media (.ts, images, large files)
      logEntry.responseHeaders = { ...responseHeaders };
      res.writeHead(statusCode, responseHeaders);
      if (req.method === 'HEAD') {
        upstreamRes.resume();
        res.end();
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        return;
      }

      let streamedBytes = 0;
      upstreamRes.on('data', chunk => {
        streamedBytes += chunk.length;
      });
      upstreamRes.on('end', () => {
        logEntry.bytesOut = streamedBytes;
        stats.bytesForwarded += streamedBytes;
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
      });
      upstreamRes.on('error', err => {
        logEntry.error = err.message;
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        res.destroy();
      });
      upstreamRes.pipe(res);
    } catch (error) {
      stats.errorResponses++;
      logEntry.status = 502;
      logEntry.error = error.message || 'Upstream forwarding failed';
      logEntry.durationMs = Math.round(performance.now() - start);
      pushLog(logEntry);
      if (!res.headersSent) {
        sendLocalJson(res, 502, {
          error: 'Forwarding request to source server failed.',
          detail: logEntry.error,
          upstreamUrl: logEntry.upstreamUrl,
        });
      } else {
        res.destroy();
      }
    }
  }

  async function start() {
    const cfg = getConfig().forwarder;
    if (server) await stop();
    const s = createServer(handleRequest);
    s.listen(cfg.port, cfg.bindHost);
    try {
      await once(s, 'listening');
    } catch (error) {
      s.close();
      throw error;
    }
    server = s;
    const addr = s.address();
    actualHost = addr.address;
    actualPort = addr.port;
    return status();
  }

  async function stop() {
    if (!server) return status();
    const s = server;
    server = null;
    actualHost = null;
    actualPort = null;
    s.close();
    s.closeAllConnections();
    return status();
  }

  async function restart() {
    await stop();
    return await start();
  }

  function status() {
    const cfg = getConfig();
    const running = Boolean(server && server.listening);
    const localHost = actualHost === '0.0.0.0' ? '127.0.0.1' : actualHost;
    return {
      running,
      bindHost: actualHost,
      port: actualPort,
      localOrigin: running ? `http://${localHost}:${actualPort}` : null,
      listenUrls: running ? buildListenUrls(actualHost, actualPort, cfg.source.portalPath) : [],
      stats: {
        ...stats,
        uniqueIncomingMacs: Array.from(uniqueMacs),
      },
    };
  }

  return {
    start,
    stop,
    restart,
    status,
    getLogs: () => logs.slice(),
    clearLogs,
    resetStats,
  };
}
