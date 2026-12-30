import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { formatMacValue, normalizeMac } from './config.mjs';
import { computeIdentity } from './identity.mjs';

const MAX_SESSIONS = 12;
const MAX_STREAMS = 1500;
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

let ffmpegChecked = false;
let ffmpegAvailable = false;

export function hasFfmpeg() {
  if (!ffmpegChecked) {
    ffmpegChecked = true;
    try {
      const check = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 2000 });
      ffmpegAvailable = check.status === 0;
    } catch {
      ffmpegAvailable = false;
    }
  }
  return ffmpegAvailable;
}

export function extractStreamUrl(rawCmd) {
  if (typeof rawCmd !== 'string') return null;
  let cleaned = rawCmd.trim();
  if (!cleaned) return null;
  // Strip common Stalker player command prefixes (ffmpeg, ffrt, ffrt2, auto, solution)
  cleaned = cleaned.replace(/^(?:ffmpeg|ffrt\d*|auto|solution)\s+/i, '').trim();
  // Sometimes cmd has extra whitespace or trailing options; take the first http(s) URL
  const match = /https?:\/\/[^\s"'<>]+/i.exec(cleaned);
  if (!match) return null;
  try {
    const parsed = new URL(match[0]);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function rewriteHlsManifest(text, baseUrl, registerChild) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.startsWith('#')) {
      // Rewrite URI="..." attributes in #EXT-X-MEDIA, #EXT-X-MAP, #EXT-X-KEY, #EXT-X-I-FRAME-STREAM-INF
      const replaced = line.replace(/URI="([^"]+)"/g, (_match, rawUri) => {
        try {
          const resolved = new URL(rawUri, baseUrl).href;
          return `URI="${registerChild(resolved, !/\.m3u8?(?:$|\?)/i.test(resolved))}"`;
        } catch {
          return _match;
        }
      });
      out.push(replaced);
      continue;
    }
    try {
      const resolved = new URL(trimmed, baseUrl).href;
      const isSeg = !/\.m3u8?(?:$|\?)/i.test(resolved);
      out.push(registerChild(resolved, isSeg));
    } catch {
      out.push(line);
    }
  }
  return out.join('\n');
}

function makeStalkerHeaders({ mac, token, delivery = 'cookie', userAgent = '', urlEncode = true, uppercase = true, range = null }) {
  const headers = {
    'accept-encoding': 'identity',
    'x-user-agent': 'Model: MAG254; Link: Ethernet',
  };
  if (userAgent) headers['user-agent'] = userAgent;
  const normalized = mac ? normalizeMac(mac, { uppercase }) : null;
  if (normalized && (delivery === 'cookie' || delivery === 'both')) {
    headers.cookie = `mac=${formatMacValue(normalized, { urlEncode, uppercase })}; stb_lang=en; timezone=UTC`;
  }
  if (token) headers.authorization = `Bearer ${token}`;
  if (range) headers.range = range;
  return headers;
}

function openStreamWithRedirects(urlString, { headers = {}, timeoutMs = 15000, rejectUnauthorized = true, maxHops = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const visited = new Set();
    let current = urlString;

    function attempt(hop) {
      let parsed;
      try {
        parsed = new URL(current);
      } catch (err) {
        return reject(err);
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return reject(new Error('Unsupported stream protocol.'));
      }
      visited.add(parsed.href);

      const isHttps = parsed.protocol === 'https:';
      const transport = isHttps ? httpsRequest : httpRequest;
      const reqHeaders = { ...headers, host: parsed.host };
      const options = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: reqHeaders,
        timeout: timeoutMs,
      };
      if (isHttps) options.rejectUnauthorized = rejectUnauthorized;

      const req = transport(options, res => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && hop < maxHops) {
          const next = new URL(res.headers.location, parsed).href;
          res.destroy();
          if (visited.has(next)) return reject(new Error('Redirect loop while opening stream.'));
          current = next;
          return attempt(hop + 1);
        }
        resolve({ req, res, finalUrl: parsed.href });
      });

      req.on('timeout', () => req.destroy(new Error(`Stream timed out after ${timeoutMs} ms`)));
      req.on('error', reject);
      req.end();
    }

    attempt(0);
  });
}

async function fetchStalkerJson(origin, pathAndQuery, { mac, token, delivery, cfg }) {
  const started = performance.now();
  const target = new URL(pathAndQuery, origin);
  const normalized = mac ? normalizeMac(mac, { uppercase: cfg.mac.uppercase }) : null;
  if (normalized && (delivery === 'query' || delivery === 'both')) {
    target.searchParams.set('mac', normalized);
  }
  const headers = makeStalkerHeaders({
    mac: normalized,
    token,
    delivery,
    userAgent: cfg.source.userAgent,
    urlEncode: cfg.mac.urlEncodeCookie,
    uppercase: cfg.mac.uppercase,
  });

  try {
    const { res, finalUrl } = await openStreamWithRedirects(target.href, {
      headers,
      timeoutMs: cfg.source.timeoutMs,
      rejectUnauthorized: cfg.source.rejectUnauthorized,
    });
    const MAX_JSON_BYTES = 64 * 1024 * 1024;
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size <= MAX_JSON_BYTES) chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const status = res.statusCode || 0;
    return {
      ok: status >= 200 && status < 400,
      status,
      durationMs: Math.round(performance.now() - started),
      url: finalUrl,
      json,
      text: text.slice(0, 2000),
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      durationMs: Math.round(performance.now() - started),
      url: target.href,
      json: null,
      text: '',
      error: err.message || 'Stalker request failed',
    };
  }
}

function detectFormat(contentType, firstBytes, urlString) {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const prefix = firstBytes.subarray(0, 64).toString('utf8').trimStart();
  if (
    prefix.startsWith('#EXTM3U') ||
    mime === 'application/vnd.apple.mpegurl' ||
    mime === 'application/x-mpegurl' ||
    mime === 'audio/mpegurl' ||
    /\.m3u8?(?:$|\?)/i.test(urlString)
  ) {
    return 'hls';
  }
  if (mime === 'video/mp2t' || (firstBytes.length >= 1 && firstBytes[0] === 0x47)) {
    return 'mpegts';
  }
  if (mime.startsWith('video/mp4') || mime.startsWith('video/webm') || mime.startsWith('audio/')) {
    return 'native';
  }
  return 'unknown';
}

export function createSimulatorController(getConfig, getForwarderStatus) {
  const sessions = new Map();
  const streams = new Map();

  function registerStream(entry) {
    const id = randomBytes(12).toString('hex');
    streams.set(id, { ...entry, createdAt: Date.now() });
    if (streams.size > MAX_STREAMS) {
      streams.delete(streams.keys().next().value);
    }
    return id;
  }

  function normalizeChannels(rawList, sessionId) {
    if (!Array.isArray(rawList)) return [];
    return rawList.map((ch, idx) => {
      const id = String(ch.id ?? idx + 1);
      const number = String(ch.number ?? idx + 1);
      const name = String(ch.name ?? `Channel ${number}`).trim();
      const cmd = String(ch.cmd || ch.cmds?.[0]?.url || '').trim();
      const rawLogo = typeof ch.logo === 'string' && /^https?:\/\//i.test(ch.logo.trim()) ? ch.logo.trim() : '';
      return {
        id,
        number,
        name,
        cmd,
        genreId: String(ch.tv_genre_id ?? ch.genre_id ?? ''),
        genreName: String(ch.tv_genre_name ?? ''),
        hd: Boolean(Number(ch.hd)),
        rawLogo,
        logoUrl: rawLogo ? `/api/sim/logo/${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}` : '',
      };
    });
  }

  async function connect({ mac = '', stbModel = 'MAG254', delivery = 'cookie' } = {}) {
    const fwd = getForwarderStatus();
    if (!fwd.running || !fwd.localOrigin) {
      throw new Error('Forwarding server is stopped. Start it first to boot the MAG Simulator.');
    }
    const cfg = getConfig();
    const origin = fwd.localOrigin;
    const apiPath = cfg.source.apiPath || '/stalker_portal/server/load.php';
    const sessionId = randomUUID().slice(0, 12);
    const bootLog = [];
    let token = null;

    // The portal is intermittently degraded: the same request shape returns a
    // plain-text "Authorization failed. 75" body or a single 14-item page
    // instead of the full ~7400 channel list, then succeeds moments later.
    // A/B testing (probe-pagin.mjs) showed request attributes (token source,
    // delivery, headers) are not the cause — retries are. So the full boot
    // sequence is re-run until the channel list looks complete.
    const MIN_FULL_CHANNELS = 100;
    const maxBootAttempts = 3;
    let bootAttempts = 0;
    let hs, prof, genresRes, chRes, rawChannels = [];

    // Identity for get_profile: derived from the MAC the gateway will actually
    // forward; the forwarder rewrites identity values to that MAC anyway, so
    // only param presence + the auth_second_step flag matter here.
    const bootMac = cfg.mac.mode === 'override'
      ? cfg.mac.activeMac
      : (mac || (cfg.mac.mode === 'fallback' ? cfg.mac.activeMac : null));
    let identParams = '';
    if (bootMac) {
      const ident = computeIdentity(normalizeMac(bootMac, { uppercase: cfg.mac.uppercase }));
      const enc = encodeURIComponent;
      // Match the full stb identity block observed in the GREEN simitv probe
      // (probe-pagin.mjs); the reduced set was the last untested difference
      // between the 14-channel and 7512-channel responses.
      identParams = `&auth_second_step=1`
        + `&sn=${enc(ident.serial)}`
        + `&device_id=${enc(ident.deviceId)}`
        + `&device_id2=${enc(ident.deviceId)}`
        + `&signature=${enc(ident.signature)}`
        + `&hw_version_2=${enc(ident.hwVersion2)}`
        + `&hw_version=1.7-BD-00`
        + `&not_valid_token=0`
        + `&timestamp=${Math.floor(Date.now() / 1000)}`
        + `&api_signature=262`
        + `&prehash=`
        + `&num_banks=2`
        + `&client_type=STB`
        + `&image_version=218`
        + `&video_out=hdmi`
        + `&metrics=${enc(ident.metrics)}`;
    }

    for (bootAttempts = 1; bootAttempts <= maxBootAttempts; bootAttempts++) {
      // 1. Handshake
      hs = await fetchStalkerJson(origin, `${apiPath}?type=stb&action=handshake&token=&JsHttpRequest=1-xml`, {
        mac,
        token,
        delivery,
        cfg,
      });
      if (hs.json?.js?.token) token = String(hs.json.js.token);

      // 2. Get Profile
      prof = await fetchStalkerJson(origin, `${apiPath}?type=stb&action=get_profile&hd=1&ver=${encodeURIComponent("ImageDescription: 0.2.18-r23-250; ImageDate: Thu Sep 13 11:31:16 EEST 2018; PORTAL version: 5.6.2; API Version: JS API version: 343; STB API version: 146; Player Engine version: 0x58c")}&stb_type=${encodeURIComponent(stbModel)}${identParams}&JsHttpRequest=1-xml`, {
        mac,
        token,
        delivery,
        cfg,
      });

      // 3. Get Genres
      genresRes = await fetchStalkerJson(origin, `${apiPath}?type=itv&action=get_genres&JsHttpRequest=1-xml`, {
        mac,
        token,
        delivery,
        cfg,
      });

      // 4. Get All Channels (fallback to get_ordered_list if empty)
      chRes = await fetchStalkerJson(origin, `${apiPath}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`, {
        mac,
        token,
        delivery,
        cfg,
      });
      rawChannels = Array.isArray(chRes.json?.js?.data)
        ? chRes.json.js.data
        : Array.isArray(chRes.json?.js)
          ? chRes.json.js
          : [];

      if (!rawChannels.length) {
        const ordered = await fetchStalkerJson(origin, `${apiPath}?type=itv&action=get_ordered_list&genre=*&p=1&JsHttpRequest=1-xml`, {
          mac,
          token,
          delivery,
          cfg,
        });
        if (Array.isArray(ordered.json?.js?.data) && ordered.json.js.data.length) {
          chRes = ordered;
          rawChannels = ordered.json.js.data;
        }
      }

      if (rawChannels.length >= MIN_FULL_CHANNELS) break;
    }

    // Log the final attempt only.
    bootLog.push({ step: 'handshake', ok: hs.ok, status: hs.status, durationMs: hs.durationMs, error: hs.error });
    bootLog.push({ step: 'get_profile', ok: prof.ok, status: prof.status, durationMs: prof.durationMs, error: prof.error });
    bootLog.push({ step: 'get_genres', ok: genresRes.ok, status: genresRes.status, durationMs: genresRes.durationMs, error: genresRes.error });
    bootLog.push({ step: 'channels', ok: chRes.ok, status: chRes.status, durationMs: chRes.durationMs, count: rawChannels.length, bootAttempts, error: chRes.error });

    const genres = Array.isArray(genresRes.json?.js)
      ? genresRes.json.js.map(g => ({ id: String(g.id ?? ''), title: String(g.title ?? g.alias ?? 'Genre') }))
      : [];
    const channels = normalizeChannels(rawChannels, sessionId);
    const profileObj = prof.json?.js && typeof prof.json.js === 'object' ? prof.json.js : null;

    const session = {
      sessionId,
      mac: mac || null,
      stbModel,
      delivery,
      token,
      profile: profileObj,
      genres,
      channels,
      channelMap: new Map(channels.map(c => [c.id, c])),
      createdAt: Date.now(),
    };
    sessions.set(sessionId, session);
    if (sessions.size > MAX_SESSIONS) {
      sessions.delete(sessions.keys().next().value);
    }

    return {
      sessionId,
      connected: Boolean(hs.ok || prof.ok || channels.length),
      mac: session.mac,
      stbModel,
      hasToken: Boolean(token),
      ffmpegAvailable: hasFfmpeg(),
      profile: profileObj,
      genres,
      channels: channels.map(({ rawLogo, ...pub }) => pub),
      bootLog,
      bootAttempts,
    };
  }

  async function tune({ sessionId = null, channelId = null, cmd = '', mac = '', delivery = 'cookie', skipCreateLink = false } = {}) {
    const fwd = getForwarderStatus();
    if (!fwd.running || !fwd.localOrigin) {
      throw new Error('Forwarding server is stopped. Start it first to tune streams.');
    }
    const cfg = getConfig();
    const session = sessionId ? sessions.get(sessionId) : null;
    const channel = session && channelId ? session.channelMap.get(String(channelId)) : null;

    const effectiveMac = session?.mac ?? (mac || cfg.mac.activeMac);
    const effectiveDelivery = session?.delivery ?? delivery;
    const effectiveToken = session?.token ?? null;
    const rawCmd = cmd || channel?.cmd || '';
    if (!rawCmd) {
      throw new Error('No channel command or stream URL provided.');
    }

    let createLinkResult = null;
    let resolvedCmd = rawCmd;

    if (!skipCreateLink) {
      const apiPath = cfg.source.apiPath || '/stalker_portal/server/load.php';
      const linkQuery = `${apiPath}?type=itv&action=create_link&cmd=${encodeURIComponent(rawCmd)}&series=&forced_storage=undefined&disable_ad=0&download=0&force_ch_link_check=0&JsHttpRequest=1-xml`;
      createLinkResult = await fetchStalkerJson(fwd.localOrigin, linkQuery, {
        mac: effectiveMac,
        token: effectiveToken,
        delivery: effectiveDelivery,
        cfg,
      });
      if (createLinkResult.ok && typeof createLinkResult.json?.js?.cmd === 'string' && createLinkResult.json.js.cmd.trim()) {
        resolvedCmd = createLinkResult.json.js.cmd.trim();
      }
    }

    const streamUrl = extractStreamUrl(resolvedCmd) || extractStreamUrl(rawCmd);
    if (!streamUrl) {
      throw new Error(
        createLinkResult?.json?.js?.error ||
        `Could not extract an HTTP/HTTPS stream URL from Stalker command: ${resolvedCmd}`
      );
    }

    const streamId = registerStream({
      url: streamUrl,
      mac: effectiveMac,
      delivery: effectiveDelivery,
      token: effectiveToken,
      isSegment: false,
    });

    return {
      streamId,
      channelName: channel?.name || 'Stream Preview',
      channelNumber: channel?.number || '',
      rawCmd,
      resolvedCmd,
      streamUrl,
      playUrl: `/api/sim/stream/${streamId}`,
      probeUrl: `/api/sim/probe/${streamId}`,
      ffmpegAvailable: hasFfmpeg(),
      createLinkStatus: createLinkResult?.status ?? null,
    };
  }

  async function probeStream(streamId) {
    const entry = streams.get(streamId);
    if (!entry) throw new Error('Stream session expired. Tune the channel again.');
    const cfg = getConfig();
    const headers = makeStalkerHeaders({
      mac: entry.mac,
      token: entry.token,
      delivery: entry.delivery,
      userAgent: cfg.source.userAgent,
      urlEncode: cfg.mac.urlEncodeCookie,
      uppercase: cfg.mac.uppercase,
    });

    const started = performance.now();
    try {
      const { res, finalUrl } = await openStreamWithRedirects(entry.url, {
        headers,
        timeoutMs: Math.min(cfg.source.timeoutMs, 10000),
        rejectUnauthorized: cfg.source.rejectUnauthorized,
      });
      const status = res.statusCode || 0;
      const contentType = String(res.headers['content-type'] || '');

      const firstChunk = await new Promise(resolve => {
        const chunks = [];
        let total = 0;
        const finish = () => {
          res.destroy();
          resolve(Buffer.concat(chunks));
        };
        const timer = setTimeout(finish, 2500);
        res.on('data', chunk => {
          chunks.push(chunk);
          total += chunk.length;
          if (total >= 16384) {
            clearTimeout(timer);
            finish();
          }
        });
        res.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
        res.on('error', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
      });

      const format = detectFormat(contentType, firstChunk, finalUrl);
      return {
        ok: status >= 200 && status < 400,
        status,
        durationMs: Math.round(performance.now() - started),
        contentType,
        format,
        finalUrl,
        bytesSampled: firstChunk.length,
        ffmpegAvailable: hasFfmpeg(),
        remuxUrl: format === 'mpegts' && hasFfmpeg() ? `/api/sim/stream/${streamId}?remux=mp4` : null,
        error: status >= 400 ? `Stream returned HTTP ${status}` : null,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        durationMs: Math.round(performance.now() - started),
        contentType: '',
        format: 'unknown',
        finalUrl: entry.url,
        bytesSampled: 0,
        ffmpegAvailable: hasFfmpeg(),
        remuxUrl: null,
        error: err.message || 'Could not open stream',
      };
    }
  }

  async function serveStream(streamId, req, res, url) {
    const entry = streams.get(streamId);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Stream session not found.');
      return;
    }

    const cfg = getConfig();
    const wantRemux = url.searchParams.get('remux') === 'mp4';
    const headers = makeStalkerHeaders({
      mac: entry.mac,
      token: entry.token,
      delivery: entry.delivery,
      userAgent: cfg.source.userAgent,
      urlEncode: cfg.mac.urlEncodeCookie,
      uppercase: cfg.mac.uppercase,
      range: entry.isSegment ? req.headers.range : null,
    });

    const { req: upstreamReq, res: upstreamRes, finalUrl } = await openStreamWithRedirects(entry.url, {
      headers,
      timeoutMs: cfg.source.timeoutMs,
      rejectUnauthorized: cfg.source.rejectUnauthorized,
    });

    const status = upstreamRes.statusCode || 502;
    const contentType = String(upstreamRes.headers['content-type'] || '');
    const isHlsHint =
      !entry.isSegment &&
      (/\.m3u8?(?:$|\?)/i.test(finalUrl) ||
        /mpegurl/i.test(contentType));

    if (isHlsHint && status >= 200 && status < 300) {
      const chunks = [];
      let size = 0;
      for await (const chunk of upstreamRes) {
        size += chunk.length;
        if (size > MAX_MANIFEST_BYTES) {
          upstreamRes.destroy();
          res.writeHead(502, { 'Content-Type': 'text/plain' }).end('HLS manifest too large.');
          return;
        }
        chunks.push(chunk);
      }
      const rawText = Buffer.concat(chunks).toString('utf8');
      const rewritten = rewriteHlsManifest(rawText, finalUrl, (childUrl, isSegment) => {
        const childId = registerStream({
          url: childUrl,
          mac: entry.mac,
          delivery: entry.delivery,
          token: entry.token,
          isSegment,
        });
        return `/api/sim/stream/${childId}`;
      });
      const body = Buffer.from(rewritten, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.apple.mpegurl',
        'Content-Length': String(body.length),
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    if (wantRemux && hasFfmpeg() && status >= 200 && status < 300) {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
      });
      const ff = spawn('ffmpeg', [
        '-hide_banner',
        '-loglevel', 'error',
        '-i', 'pipe:0',
        '-c', 'copy',
        '-f', 'mp4',
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        'pipe:1',
      ], { stdio: ['pipe', 'pipe', 'ignore'] });

      const cleanup = () => {
        upstreamReq.destroy();
        upstreamRes.destroy();
        if (!ff.killed) ff.kill('SIGKILL');
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      ff.on('error', () => { cleanup(); if (!res.writableEnded) res.end(); });
      upstreamRes.pipe(ff.stdin);
      ff.stdout.pipe(res);
      return;
    }

    // Direct streaming for HLS segments, MP4, WebM, or raw TS
    const outHeaders = {
      'Content-Type': contentType || (entry.isSegment ? 'video/mp2t' : 'application/octet-stream'),
      'Cache-Control': 'no-store',
    };
    if (upstreamRes.headers['content-length']) outHeaders['Content-Length'] = upstreamRes.headers['content-length'];
    if (upstreamRes.headers['content-range']) outHeaders['Content-Range'] = upstreamRes.headers['content-range'];
    if (upstreamRes.headers['accept-ranges']) outHeaders['Accept-Ranges'] = upstreamRes.headers['accept-ranges'];

    res.writeHead(status, outHeaders);
    if (req.method === 'HEAD') {
      upstreamRes.destroy();
      res.end();
      return;
    }
    const cleanup = () => {
      upstreamReq.destroy();
      upstreamRes.destroy();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    upstreamRes.pipe(res);
  }

  async function serveLogo(sessionId, channelId, res) {
    const session = sessions.get(sessionId);
    const channel = session?.channelMap.get(channelId);
    if (!channel?.rawLogo) {
      res.writeHead(404).end();
      return;
    }
    const cfg = getConfig();
    try {
      const { res: upstreamRes } = await openStreamWithRedirects(channel.rawLogo, {
        headers: makeStalkerHeaders({
          mac: session.mac,
          token: session.token,
          delivery: session.delivery,
          userAgent: cfg.source.userAgent,
        }),
        timeoutMs: 6000,
        rejectUnauthorized: cfg.source.rejectUnauthorized,
      });
      const mime = String(upstreamRes.headers['content-type'] || 'image/jpeg').split(';')[0];
      if (!mime.startsWith('image/')) {
        upstreamRes.destroy();
        res.writeHead(404).end();
        return;
      }
      res.writeHead(upstreamRes.statusCode || 200, {
        'Content-Type': mime,
        'Cache-Control': 'max-age=300',
      });
      upstreamRes.pipe(res);
    } catch {
      if (!res.headersSent) res.writeHead(404).end();
    }
  }

  return {
    connect,
    tune,
    probeStream,
    serveStream,
    serveLogo,
  };
}
