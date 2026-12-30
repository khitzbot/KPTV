import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Agent as HttpAgent, createServer, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import {
  extractMacFromRequest,
  formatMacValue,
  listNetworkInterfaces,
  parseSourceUrl,
  removeCookieMac,
  setCookieMac,
} from './config.mjs';
import { computeIdentity, rewriteIdentityParams } from './identity.mjs';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  // Strip Cloudflare/proxy loop headers so upstream servers behind Cloudflare do not reject requests
  'cdn-loop',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'cf-ew-via',
  'true-client-ip',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
]);

const MAX_LOG_ENTRIES = 120;
const MAX_REWRITE_BYTES = 16 * 1024 * 1024;
// Step 2: cap for log-only previews on the stream-through path. Bodies that
// are previewable but not rewritten no longer buffer fully just for the log;
// they pipe to the client as they arrive and the log keeps this many bytes.
const PREVIEW_CAP_BYTES = 2 * 1024;

// Shared keep-alive agents so repeated upstream requests (static assets, watchdog polling,
// load.php endpoints) reuse established TCP/TLS connections instead of paying DNS+TCP+TLS
// setup cost per request. LIFO scheduling prefers recently-used (warm) sockets.
const AGENT_OPTIONS = {
  keepAlive: true,
  keepAliveMsecs: 30000,
  maxSockets: 32,
  maxTotalSockets: 64,
  scheduling: 'lifo',
};
const httpAgent = new HttpAgent(AGENT_OPTIONS);
const httpsAgent = new HttpsAgent(AGENT_OPTIONS);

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

function buildListenUrls(bindHost, port, portalPath, publicUrl = '') {
  const cleanPortal = portalPath.startsWith('/') ? portalPath : '/' + portalPath;
  const urls = [];
  if (publicUrl) {
    urls.push({
      host: 'public',
      isPublic: true,
      rootUrl: publicUrl,
      portalUrl: `${publicUrl}${cleanPortal}`,
    });
  }
  const hosts = [];
  if (bindHost === '0.0.0.0') {
    hosts.push('127.0.0.1');
    for (const nic of listNetworkInterfaces()) {
      if (!nic.internal && nic.address !== '0.0.0.0') hosts.push(nic.address);
    }
  } else {
    hosts.push(bindHost);
  }
  for (const host of hosts) {
    urls.push({
      host,
      isPublic: false,
      rootUrl: `http://${host}:${port}`,
      portalUrl: `http://${host}:${port}${cleanPortal}`,
    });
  }
  return urls;
}

export function resolveEffectiveSource(cfg, mockStatus) {
  if (cfg.source.mode === 'mock') {
    const origin = mockStatus?.origin || `http://${cfg.mockSource.host}:${cfg.mockSource.port}`;
    return {
      mode: 'mock',
      origin,
      basePath: '',
      url: origin,
      available: Boolean(mockStatus?.running),
    };
  }
  const parsed = parseSourceUrl(cfg.source.url);
  if (!parsed) {
    throw new Error('Invalid custom source server URL.');
  }
  return {
    mode: 'custom',
    origin: parsed.origin,
    basePath: parsed.basePath,
    url: parsed.url,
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
  let resolvedCache = null;
  let inflightResolve = null;
  const logs = [];
  const uniqueMacs = new Set();
  // forwardedMac -> server-issued handshake random. The Stalker server binds
  // each session to the random it hands out at handshake; presenting a
  // different random in metrics on later calls breaks the device binding
  // ("Device conflict - device_id mismatch"), so we capture and reuse it.
  const handshakeRandoms = new Map();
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

  function clearResolvedCache() {
    resolvedCache = null;
  }

  function getResolvedSource() {
    return resolvedCache ? { ...resolvedCache } : null;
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

  function probeSingleHop(urlObj, cfg) {
    return new Promise((resolve, reject) => {
      const isHttps = urlObj.protocol === 'https:';
      const transport = isHttps ? httpsRequest : httpRequest;
      const headers = {
        'accept-encoding': 'identity',
        host: urlObj.host,
        ...(cfg.source.userAgent ? { 'user-agent': cfg.source.userAgent } : {}),
      };
      for (const [k, v] of Object.entries(cfg.source.extraHeaders || {})) {
        headers[k.toLowerCase()] = v;
      }
      const options = {
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        port: urlObj.port || (isHttps ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        method: 'GET',
        headers,
        timeout: cfg.source.timeoutMs,
        agent: isHttps ? httpsAgent : httpAgent,
      };
      if (isHttps) options.rejectUnauthorized = cfg.source.rejectUnauthorized;

      const req = transport(options, res => {
        const statusCode = res.statusCode || 0;
        const location = res.headers.location || null;
        res.destroy();
        resolve({ statusCode, location });
      });
      req.on('timeout', () => req.destroy(new Error(`Redirect probe timed out after ${cfg.source.timeoutMs} ms`)));
      req.on('error', reject);
      req.end();
    });
  }

  async function resolveSourceNow({ force = true } = {}) {
    const cfg = getConfig();
    if (cfg.source.mode !== 'custom' || !cfg.source.followRedirects) {
      resolvedCache = null;
      return null;
    }
    const ttlMs = (cfg.source.redirectCacheSeconds ?? 300) * 1000;
    if (!force && resolvedCache && resolvedCache.entryUrl === cfg.source.url && !resolvedCache.error) {
      if (ttlMs > 0 && Date.now() - resolvedCache.resolvedAtMs < ttlMs) {
        return { ...resolvedCache };
      }
    }
    if (inflightResolve) return inflightResolve;

    inflightResolve = (async () => {
      const entryParsed = parseSourceUrl(cfg.source.url);
      if (!entryParsed) return null;
      let current = new URL(entryParsed.url);
      const chain = [current.href];
      let error = null;

      try {
        for (let hop = 0; hop < 5; hop++) {
          const { statusCode, location } = await probeSingleHop(current, cfg);
          if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
            const next = new URL(location, current);
            if (!['http:', 'https:'].includes(next.protocol)) break;
            if (chain.includes(next.href)) break;
            chain.push(next.href);
            current = next;
            continue;
          }
          break;
        }
      } catch (err) {
        error = err.message || 'Could not resolve source redirect';
      }

      const finalParsed = parseSourceUrl(current.href) || entryParsed;
      resolvedCache = {
        entryUrl: cfg.source.url,
        resolvedUrl: current.href,
        origin: finalParsed.origin,
        basePath: finalParsed.basePath,
        detectedPortalPath: finalParsed.detectedPortalPath,
        detectedApiPath: finalParsed.detectedApiPath,
        redirected: chain.length > 1,
        redirectChain: chain,
        resolvedAt: new Date().toISOString(),
        resolvedAtMs: Date.now(),
        error,
      };
      return { ...resolvedCache };
    })().finally(() => {
      inflightResolve = null;
    });

    return inflightResolve;
  }

  function proxyUpstream(targetUrl, method, headers, body, cfg, { rawNoBufferOnRedirect = false } = {}) {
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
        agent: isHttps ? httpsAgent : httpAgent,
      };
      if (isHttps) {
        options.rejectUnauthorized = cfg.source.rejectUnauthorized;
      }

      const upstreamReq = transport(options, upstreamRes => {
        const statusCode = upstreamRes.statusCode || 0;
        if (rawNoBufferOnRedirect && [301, 302, 303, 307, 308].includes(statusCode) && upstreamRes.headers.location) {
          resolve({ upstreamRes, bufferedBody: null, truncated: false, isRedirect: true });
          return;
        }
        const chunks = [];
        let size = 0;
        const contentType = String(upstreamRes.headers['content-type'] || '');
        const shouldRewrite = cfg.forwarder.rewriteUrls && isRewritableContentType(contentType);
        const shouldBuffer =
          shouldRewrite ||
          (cfg.forwarder.logBodies && isPreviewableContentType(contentType));

        if (!shouldBuffer) {
          resolve({ upstreamRes, bufferedBody: null, truncated: false, isRedirect: false, stream: false });
          return;
        }

        // Previewable but not rewritable: do not hold the whole body. Resolve
        // immediately and let the caller stream bytes through as they arrive;
        // the caller captures a PREVIEW_CAP_BYTES-capped preview for the log.
        if (!shouldRewrite) {
          resolve({ upstreamRes, bufferedBody: null, truncated: false, isRedirect: false, stream: true });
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
            truncated: size > MAX_REWRITE_BYTES,
            isRedirect: false,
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

  async function proxyUpstreamWithRedirects(initialUrl, method, headers, body, cfg, forwarderHost) {
    let currentUrl = initialUrl;
    let currentMethod = method;
    let currentHeaders = { ...headers };
    let currentBody = body;
    const hopChain = [currentUrl.href];
    const follow = Boolean(cfg.source.followRedirects);

    for (let hop = 0; hop <= (follow ? 5 : 0); hop++) {
      currentHeaders.host = cfg.forwarder.preserveHost ? forwarderHost : currentUrl.host;
      const result = await proxyUpstream(currentUrl, currentMethod, currentHeaders, currentBody, cfg, {
        rawNoBufferOnRedirect: follow && hop < 5,
      });

      if (result.isRedirect && result.upstreamRes.headers.location) {
        const location = result.upstreamRes.headers.location;
        const statusCode = result.upstreamRes.statusCode || 302;
        result.upstreamRes.destroy();
        const nextUrl = new URL(location, currentUrl);
        if (!['http:', 'https:'].includes(nextUrl.protocol) || hopChain.includes(nextUrl.href)) {
          return { ...result, finalUrl: currentUrl, hopChain, finalHeaders: currentHeaders };
        }
        hopChain.push(nextUrl.href);
        currentUrl = nextUrl;
        if (statusCode === 303 || ((statusCode === 301 || statusCode === 302) && currentMethod === 'POST')) {
          currentMethod = 'GET';
          currentBody = Buffer.alloc(0);
          delete currentHeaders['content-length'];
          delete currentHeaders['content-type'];
        }
        continue;
      }

      return { ...result, finalUrl: currentUrl, hopChain, finalHeaders: currentHeaders };
    }
    throw new Error('Too many upstream redirects.');
  }

  async function handleRequest(req, res) {
    const start = performance.now();
    const cfg = getConfig();
    const socketIp = normalizeIp(req.socket.remoteAddress);
    const cfIp = cfg.forwarder.trustProxy ? String(req.headers['cf-connecting-ip'] || '').trim() : '';
    const forwardedFor = cfg.forwarder.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    const clientIp = normalizeIp(cfIp || forwardedFor) || socketIp;

    const forwardedProto = cfg.forwarder.trustProxy
      ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
      : '';
    const proto = forwardedProto === 'https' ? 'https' : 'http';
    const forwardedHost = cfg.forwarder.trustProxy
      ? String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()
      : '';
    const forwarderHost = forwardedHost || req.headers.host || `${actualHost === '0.0.0.0' ? '127.0.0.1' : actualHost}:${actualPort}`;
    const isLoopbackHost = forwarderHost === `127.0.0.1:${actualPort}` || forwarderHost === `localhost:${actualPort}`;
    const forwarderOrigin = (cfg.forwarder.publicUrl && !isLoopbackHost)
      ? cfg.forwarder.publicUrl
      : `${proto}://${forwarderHost}`;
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
      redirectChain: [],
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

      // 3. Resolve upstream source server (including DynDNS / rotating redirects)
      const source = resolveEffectiveSource(cfg, getMockStatus());
      if (source.mode === 'mock' && !source.available) {
        stats.errorResponses++;
        logEntry.status = 503;
        logEntry.error = 'Built-in Mock Stalker source server is stopped.';
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        return sendLocalJson(res, 503, { error: logEntry.error });
      }

      let activeOrigin = source.origin;
      let activeBasePath = source.basePath;
      let usedCachedRedirect = false;

      if (source.mode === 'custom' && cfg.source.followRedirects) {
        const hadCache = Boolean(resolvedCache && resolvedCache.entryUrl === cfg.source.url && !resolvedCache.error);
        const resolved = await resolveSourceNow({ force: false });
        if (resolved && !resolved.error) {
          activeOrigin = resolved.origin;
          activeBasePath = resolved.basePath;
          usedCachedRedirect = hadCache && resolved.redirected;
          if (resolved.redirected) {
            logEntry.redirectChain = [...resolved.redirectChain];
          }
        }
      }

      const buildTargetUrl = (origin, basePath) => {
        let upstreamPath = incomingUrl.pathname;
        if (basePath && upstreamPath !== basePath && !upstreamPath.startsWith(basePath + '/')) {
          upstreamPath = basePath + (upstreamPath.startsWith('/') ? upstreamPath : '/' + upstreamPath);
        }
        return new URL(upstreamPath + incomingUrl.search, origin);
      };

      let targetUrl = buildTargetUrl(activeOrigin, activeBasePath);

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

      // Ask upstream for an uncompressed payload when we must inspect and
      // rewrite the body ourselves; stream-through paths keep the client's
      // own accept-encoding.
      if (cfg.forwarder.rewriteUrls) {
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
      }

      // 4b. Device identity spoofing: rewrite sn / device_id / device_id2 /
      // signature / metrics / hw_version_2 (when present) to the identity the
      // server derives from the forwarded MAC. With
      // enable_device_id_validation = true the identity must be consistent per
      // MAC or the registration is permanently locked, and it is a pure
      // function of the MAC, so all boxes behind this gateway present one
      // consistent identity per forwarded MAC.
      const identityOptions = handshakeRandoms.has(forwardedMac)
        ? { random: handshakeRandoms.get(forwardedMac) }
        : {};
      const applyIdentity = (url) => rewriteIdentityParams(url, forwardedMac, identityOptions);
      if (forwardedMac) {
        logEntry.rewrittenIdentityParams = applyIdentity(targetUrl);
        logEntry.identity = computeIdentity(forwardedMac, identityOptions);
        outHeaders.referer = `${targetUrl.origin}${activeBasePath || '/stalker_portal'}/c/index.html`;
        outHeaders['x-user-agent'] = 'Model: MAG250; Link: WiFi';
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

      // 5. Execute upstream request (with automatic re-resolution if a DynDNS target rotated)
      let proxyResult;
      try {
        proxyResult = await proxyUpstreamWithRedirects(targetUrl, req.method || 'GET', outHeaders, reqBody, cfg, forwarderHost);
      } catch (firstError) {
        if (source.mode === 'custom' && cfg.source.followRedirects && usedCachedRedirect) {
          const refreshed = await resolveSourceNow({ force: true });
          if (refreshed && !refreshed.error && refreshed.origin !== activeOrigin) {
            activeOrigin = refreshed.origin;
            activeBasePath = refreshed.basePath;
            targetUrl = buildTargetUrl(activeOrigin, activeBasePath);
            if (forwardedMac) {
              if (cfg.mac.sendInQuery) {
                targetUrl.searchParams.set('mac', formatMacValue(forwardedMac, {
                  uppercase: cfg.mac.uppercase,
                  urlEncode: false,
                }));
              }
              applyIdentity(targetUrl);
            }
            logEntry.redirectChain = [...refreshed.redirectChain];
            proxyResult = await proxyUpstreamWithRedirects(targetUrl, req.method || 'GET', outHeaders, reqBody, cfg, forwarderHost);
          } else {
            throw firstError;
          }
        } else {
          throw firstError;
        }
      }

      const { upstreamRes, bufferedBody, truncated, stream, finalUrl, hopChain, finalHeaders } = proxyResult;
      logEntry.upstreamUrl = finalUrl.href;
      logEntry.forwardedHeaders = { ...finalHeaders };
      if (hopChain.length > 1) {
        logEntry.redirectChain = [...new Set([...logEntry.redirectChain, ...hopChain])];
      }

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

      const originsToRewrite = new Set([source.origin, activeOrigin, finalUrl.origin].filter(Boolean));

      // Rewrite Location header if pointing back to any upstream origin
      if (cfg.forwarder.rewriteUrls && typeof responseHeaders.location === 'string') {
        for (const upstreamOrigin of originsToRewrite) {
          if (responseHeaders.location.startsWith(upstreamOrigin)) {
            responseHeaders.location = forwarderOrigin + responseHeaders.location.slice(upstreamOrigin.length);
            break;
          }
        }
      }

      if (bufferedBody !== null) {
        let finalBuffer = bufferedBody;
        const contentType = String(responseHeaders['content-type'] || '');

        // Capture the server-issued random from the stb handshake response so
        // subsequent requests for this MAC can bind to the same session.
        if (
          forwardedMac &&
          incomingUrl.searchParams.get('action') === 'handshake' &&
          (contentType.includes('application/json') || contentType.includes('text/plain'))
        ) {
          try {
            const parsed = JSON.parse(bufferedBody.toString('utf8'));
            const issuedRandom = parsed && (parsed.random ?? (parsed.js && parsed.js.random));
            if (typeof issuedRandom === 'string' && /^[0-9a-f]{40}$/i.test(issuedRandom)) {
              handshakeRandoms.set(forwardedMac, issuedRandom.toLowerCase());
              logEntry.capturedHandshakeRandom = issuedRandom.toLowerCase();
            }
          } catch {
            // Non-JSON or unexpected handshake body; keep the deterministic default.
          }
        }
        if (cfg.forwarder.rewriteUrls && isRewritableContentType(contentType)) {
          let rewritten = bufferedBody.toString('utf8');
          const escapedForwarder = forwarderOrigin.replaceAll('/', '\\/');
          for (const upstreamOrigin of originsToRewrite) {
            const escapedUpstream = upstreamOrigin.replaceAll('/', '\\/');
            rewritten = rewritten
              .replaceAll(upstreamOrigin, forwarderOrigin)
              .replaceAll(escapedUpstream, escapedForwarder);
          }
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

      // The buffer loop already consumed upstreamRes when it exceeded the cap;
      // piping it here would send a silent empty body. Fail loudly instead.
      if (truncated) {
        logEntry.error = `Response body exceeded ${MAX_REWRITE_BYTES} bytes and was dropped.`;
        logEntry.responseHeaders = { ...responseHeaders, 'content-length': '0' };
        res.writeHead(502, {
          ...responseHeaders,
          'content-type': 'application/json',
          'content-length': String(JSON.stringify({ error: 'Response body too large for gateway buffering.' }).length),
        });
        res.end(JSON.stringify({ error: 'Response body too large for gateway buffering.' }));
        logEntry.status = 502;
        logEntry.bytesOut = 0;
        logEntry.durationMs = Math.round(performance.now() - start);
        pushLog(logEntry);
        upstreamRes.destroy();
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
      const previewChunks = [];
      let previewSize = 0;
      upstreamRes.on('data', chunk => {
        streamedBytes += chunk.length;
        if (stream && previewSize < PREVIEW_CAP_BYTES) {
          const take = Math.min(chunk.length, PREVIEW_CAP_BYTES - previewSize);
          previewChunks.push(chunk.subarray(0, take));
          previewSize += take;
        }
      });
      upstreamRes.on('end', () => {
        if (stream) {
          logEntry.responsePreview = Buffer.concat(previewChunks).toString('utf8').slice(0, 4096);
        }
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
      listenUrls: running ? buildListenUrls(actualHost, actualPort, cfg.source.portalPath, cfg.forwarder.publicUrl) : [],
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
    resolveSourceNow,
    getResolvedSource,
    clearResolvedCache,
  };
}
