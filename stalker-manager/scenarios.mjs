import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { formatMacValue, normalizeMac } from './config.mjs';
import { resolveEffectiveSource } from './forwarder.mjs';

function sendRawRequest(urlString, { method = 'GET', headers = {}, timeoutMs = 10000, rejectUnauthorized = true } = {}) {
  return new Promise(resolve => {
    const started = performance.now();
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch (err) {
      return resolve({
        ok: false,
        status: 0,
        durationMs: 0,
        url: urlString,
        headers: {},
        body: '',
        json: null,
        error: err.message,
      });
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? httpsRequest : httpRequest;
    const options = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        'accept-encoding': 'identity',
        ...headers,
      },
      timeout: timeoutMs,
    };
    if (isHttps) options.rejectUnauthorized = rejectUnauthorized;

    const req = transport(options, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size <= 512 * 1024) chunks.push(chunk);
      });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {}
        const status = res.statusCode || 0;
        resolve({
          ok: status >= 200 && status < 400,
          status,
          durationMs: Math.round(performance.now() - started),
          url: urlString,
          headers: res.headers,
          body: body.slice(0, 8192),
          json,
          error: null,
        });
      });
      res.on('error', err => {
        resolve({
          ok: false,
          status: res.statusCode || 0,
          durationMs: Math.round(performance.now() - started),
          url: urlString,
          headers: res.headers,
          body: '',
          json: null,
          error: err.message,
        });
      });
    });

    req.on('timeout', () => req.destroy(new Error(`Timed out after ${timeoutMs} ms`)));
    req.on('error', err => {
      resolve({
        ok: false,
        status: 0,
        durationMs: Math.round(performance.now() - started),
        url: urlString,
        headers: {},
        body: '',
        json: null,
        error: err.message,
      });
    });
    req.end();
  });
}

function buildClientTestRequest(baseOrigin, pathAndQuery, { clientMac, delivery = 'cookie', token = null, urlEncode = true, uppercase = true }) {
  const target = new URL(pathAndQuery, baseOrigin);
  const headers = {};
  const normalized = clientMac ? normalizeMac(clientMac, { uppercase }) : null;

  if (normalized && (delivery === 'cookie' || delivery === 'both')) {
    headers.cookie = `mac=${formatMacValue(normalized, { urlEncode, uppercase })}; stb_lang=en; timezone=UTC`;
  }
  if (normalized && (delivery === 'query' || delivery === 'both')) {
    target.searchParams.set('mac', normalized);
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  return { url: target.href, headers, sentMac: normalized };
}

export async function testConnectivity({ cfg, forwarderStatus, mockStatus, resolveSourceNow = null }) {
  const source = resolveEffectiveSource(cfg, mockStatus);
  let resolved = null;
  let probeOrigin = source.origin;
  let apiPath = cfg.source.apiPath || '/stalker_portal/server/load.php';

  if (source.mode === 'custom' && cfg.source.followRedirects && typeof resolveSourceNow === 'function') {
    resolved = await resolveSourceNow({ force: true });
    if (resolved && !resolved.error) {
      probeOrigin = resolved.origin;
      if (resolved.redirected && resolved.detectedApiPath && !cfg.source.apiPath) {
        apiPath = resolved.detectedApiPath;
      }
    }
  }

  const probeQuery = `${apiPath}?type=stb&action=handshake&JsHttpRequest=1-xml`;

  const directReq = buildClientTestRequest(probeOrigin, probeQuery, {
    clientMac: cfg.mac.activeMac,
    delivery: 'cookie',
    urlEncode: cfg.mac.urlEncodeCookie,
    uppercase: cfg.mac.uppercase,
  });

  const direct = await sendRawRequest(directReq.url, {
    headers: {
      ...(cfg.source.userAgent ? { 'user-agent': cfg.source.userAgent } : {}),
      ...directReq.headers,
    },
    timeoutMs: cfg.source.timeoutMs,
    rejectUnauthorized: cfg.source.rejectUnauthorized,
  });

  let viaForwarder = null;
  if (forwarderStatus.running && forwarderStatus.localOrigin) {
    const fwdReq = buildClientTestRequest(forwarderStatus.localOrigin, probeQuery, {
      clientMac: cfg.mac.activeMac,
      delivery: 'cookie',
      urlEncode: cfg.mac.urlEncodeCookie,
      uppercase: cfg.mac.uppercase,
    });
    viaForwarder = await sendRawRequest(fwdReq.url, {
      headers: fwdReq.headers,
      timeoutMs: cfg.source.timeoutMs,
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    source,
    resolved,
    direct,
    viaForwarder,
  };
}

export async function runStalkerScenario({
  cfg,
  forwarderStatus,
  scenario = 'full_sequence',
  clientMac = '',
  delivery = 'cookie',
  customPath = '',
}) {
  if (!forwarderStatus.running || !forwarderStatus.localOrigin) {
    throw new Error('Forwarding server is not running. Start it first to run scenarios through it.');
  }

  const origin = forwarderStatus.localOrigin;
  const apiPath = cfg.source.apiPath || '/stalker_portal/server/load.php';
  const portalPath = cfg.source.portalPath || '/stalker_portal/c/';
  const steps = [];
  let token = null;

  async function execStep(name, pathAndQuery) {
    const reqSpec = buildClientTestRequest(origin, pathAndQuery, {
      clientMac,
      delivery,
      token,
      urlEncode: cfg.mac.urlEncodeCookie,
      uppercase: cfg.mac.uppercase,
    });
    const result = await sendRawRequest(reqSpec.url, {
      headers: reqSpec.headers,
      timeoutMs: cfg.source.timeoutMs,
    });
    if (result.json?.js?.token) {
      token = result.json.js.token;
    }
    const step = {
      name,
      path: pathAndQuery,
      sentMac: reqSpec.sentMac || null,
      delivery,
      usedToken: Boolean(reqSpec.headers.authorization),
      ...result,
    };
    steps.push(step);
    return step;
  }

  if (scenario === 'full_sequence') {
    await execStep('1. STB Handshake', `${apiPath}?type=stb&action=handshake&JsHttpRequest=1-xml`);
    await execStep('2. Get Profile', `${apiPath}?type=stb&action=get_profile&JsHttpRequest=1-xml`);
    await execStep('3. Get Genres', `${apiPath}?type=itv&action=get_genres&JsHttpRequest=1-xml`);
    const listStep = await execStep('4. Get All Channels', `${apiPath}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`);
    const firstCmd = listStep.json?.js?.data?.[0]?.cmd || 'ffmpeg http://127.0.0.1/stream/ridge/index.m3u8';
    await execStep(
      '5. Create Stream Link',
      `${apiPath}?type=itv&action=create_link&cmd=${encodeURIComponent(firstCmd)}&JsHttpRequest=1-xml`
    );
  } else if (scenario === 'handshake') {
    await execStep('STB Handshake', `${apiPath}?type=stb&action=handshake&JsHttpRequest=1-xml`);
  } else if (scenario === 'profile') {
    await execStep('Get Profile', `${apiPath}?type=stb&action=get_profile&JsHttpRequest=1-xml`);
  } else if (scenario === 'account_info') {
    await execStep('Account Info', `${apiPath}?type=account_info&action=get_main_info&JsHttpRequest=1-xml`);
  } else if (scenario === 'genres') {
    await execStep('Get Genres', `${apiPath}?type=itv&action=get_genres&JsHttpRequest=1-xml`);
  } else if (scenario === 'channels') {
    await execStep('Get All Channels', `${apiPath}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`);
  } else if (scenario === 'watchdog') {
    await execStep('Watchdog Ping', `${apiPath}?type=watchdog&action=get_events&JsHttpRequest=1-xml`);
  } else if (scenario === 'portal') {
    await execStep('Portal Landing Page', portalPath);
  } else if (scenario === 'custom') {
    const clean = customPath.trim().startsWith('/') ? customPath.trim() : '/' + customPath.trim();
    await execStep('Custom Request', clean || '/');
  } else {
    throw new Error(`Unknown scenario: ${scenario}`);
  }

  return {
    ranAt: new Date().toISOString(),
    scenario,
    clientMac: clientMac || null,
    delivery,
    macMode: cfg.mac.mode,
    activeMac: cfg.mac.activeMac,
    passed: steps.filter(s => s.ok).length,
    total: steps.length,
    steps,
  };
}
