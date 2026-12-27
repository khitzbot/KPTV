import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { livePlaylist } from '../local-demo/live.mjs';
import { extractMacFromRequest } from './config.mjs';

const MEDIA_ROOT = new URL('../browser-prototype/demo/', import.meta.url);
const SHOWS = [
  ['ridge', 'Alpine Dusk', 'Nature'],
  ['tide', 'Ocean Drift', 'Coast'],
  ['orbit', 'Polar Night', 'Aurora'],
];

function sendJson(res, payload, status = 200) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, text, type = 'text/plain; charset=utf-8', status = 200) {
  const body = Buffer.from(text);
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function isStalkerApiPath(pathname, searchParams) {
  if (/^\/(?:stalker_portal\/)?(?:c\/)?(?:portal\.php|server\/load\.php|load\.php|middleware\.php)$/.test(pathname)) {
    return true;
  }
  return searchParams.has('action') && ['/', '/c', '/c/', '/stalker_portal/', '/stalker_portal/c', '/stalker_portal/c/'].includes(pathname);
}

function isPortalLanding(pathname) {
  return ['/', '/c', '/c/', '/stalker_portal', '/stalker_portal/', '/stalker_portal/c', '/stalker_portal/c/'].includes(pathname);
}

async function readBody(req, maxBytes = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createMockStalkerController(getConfig) {
  let server = null;
  let actualHost = null;
  let actualPort = null;
  const startedAt = performance.now();
  const tokens = new Map();
  const stats = {
    requests: 0,
    apiCalls: 0,
    authorized: 0,
    denied: 0,
    streamHits: 0,
    lastMac: null,
    lastAction: null,
    lastActivity: null,
  };

  function checkMac(macInfo, cfg) {
    if (!cfg.mockSource.enforceMacRegistry) {
      return { ok: true, profile: null, reason: 'open' };
    }
    if (!macInfo.mac) {
      return { ok: false, profile: null, reason: 'missing_mac' };
    }
    const profile = cfg.mac.profiles.find(p => p.mac === macInfo.mac);
    if (!profile) {
      return { ok: false, profile: null, reason: 'unregistered_mac' };
    }
    if (profile.status !== 'active') {
      return { ok: false, profile, reason: `mac_${profile.status}` };
    }
    return { ok: true, profile, reason: 'registered' };
  }

  function channelList(origin) {
    return SHOWS.map(([slug, name, genre], index) => {
      const id = String(index + 1);
      const streamUrl = `${origin}/stream/${slug}/index.m3u8`;
      const cmd = `ffmpeg ${streamUrl}`;
      return {
        id,
        number: id,
        name,
        cmd,
        logo: `${origin}/art/${slug}.jpg`,
        tv_genre_id: '1',
        tv_genre_name: genre,
        status: 1,
        censored: 0,
        archive: 0,
        tv_archive: 0,
        hd: 1,
        lock: 0,
        locked: 0,
        fav: 0,
        use_http_tmp_link: 0,
        use_load_balancing: 0,
        xmltv_id: slug,
        cmds: [{
          id,
          ch_id: id,
          url: cmd,
          status: '1',
          priority: '0',
          use_http_tmp_link: '0',
          use_load_balancing: '0',
        }],
      };
    });
  }

  async function handleStalkerApi(req, res, url, cfg, origin) {
    stats.apiCalls++;
    const params = new URLSearchParams(url.searchParams);
    if (req.method === 'POST') {
      const raw = (await readBody(req)).toString('utf8');
      const form = new URLSearchParams(raw);
      for (const [k, v] of form) {
        if (!params.has(k)) params.set(k, v);
      }
    }

    const type = params.get('type') || '';
    const action = params.get('action') || '';
    const macInfo = extractMacFromRequest(req.headers, params);
    stats.lastMac = macInfo.mac || macInfo.raw || null;
    stats.lastAction = `${type || 'unknown'}/${action || 'unknown'}`;

    const access = checkMac(macInfo, cfg);
    if (!access.ok) {
      stats.denied++;
      return sendJson(res, {
        js: {
          status: 2,
          error: `MAC denied (${access.reason})`,
          received_mac: macInfo.mac || macInfo.raw || null,
          mac_source: macInfo.source,
        },
      }, 403);
    }

    if (cfg.mockSource.requireToken && !(type === 'stb' && action === 'handshake')) {
      const auth = String(req.headers.authorization || '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const record = token ? tokens.get(token) : null;
      if (!record || (macInfo.mac && record.mac && record.mac !== macInfo.mac)) {
        stats.denied++;
        return sendJson(res, {
          js: {
            status: 2,
            error: 'Authorization Bearer token required (run stb/handshake first)',
          },
        }, 401);
      }
    }

    stats.authorized++;
    const channels = channelList(origin);
    const nowSec = Math.floor(Date.now() / 1000);
    const endSec = nowSec + 365 * 86400;

    if (type === 'stb') {
      switch (action) {
        case 'handshake': {
          const token = randomUUID().replaceAll('-', '');
          const random = randomUUID().replaceAll('-', '');
          tokens.set(token, { mac: macInfo.mac, issuedAt: Date.now() });
          if (tokens.size > 200) tokens.delete(tokens.keys().next().value);
          return sendJson(res, {
            js: {
              token,
              random,
              not_valid: 0,
              received_mac: macInfo.mac,
              mac_source: macInfo.source,
            },
          });
        }
        case 'get_profile':
          return sendJson(res, {
            js: {
              id: access.profile?.id || '1',
              status: 0,
              block_msg: '',
              name: access.profile?.label || cfg.mockSource.portalName,
              fname: access.profile?.label || cfg.mockSource.portalName,
              login: access.profile?.id || 'demo',
              mac: macInfo.mac || '00:00:00:00:00:00',
              stb_type: cfg.mockSource.stbType,
              tariff_plan_id: 1,
              tariff_plan: 'KPTV Local Test Plan',
              default_lang: 'en',
              locale: 'en_US',
              timezone: 'UTC',
              expire_billing_date: new Date(endSec * 1000).toISOString(),
              end_date: String(endSec),
              watchdog_timeout: 60,
              allowed_stb_types: [cfg.mockSource.stbType, 'MAG250', 'MAG254', 'MAG322'],
              show_channel_logo: 1,
              playback_limit: 0,
            },
          });
        case 'get_modules':
          return sendJson(res, {
            js: {
              all_modules: ['tv', 'settings'],
              enabled_modules: ['tv'],
              disabled_modules: [],
              restricted_modules: [],
            },
          });
        case 'get_localization':
          return sendJson(res, { js: { lang: 'en', portal: cfg.mockSource.portalName } });
        default:
          return sendJson(res, { js: true });
      }
    }

    if (type === 'account_info') {
      return sendJson(res, {
        js: {
          id: 1,
          name: access.profile?.label || 'KPTV Test Subscriber',
          fname: access.profile?.label || 'KPTV Test Subscriber',
          mac: macInfo.mac,
          status: 'Active',
          end_date: String(endSec),
          tariff_plan: 'KPTV Local Test Plan',
          account: access.profile?.id || 'local-test',
          balance: 0,
        },
      });
    }

    if (type === 'watchdog') {
      return sendJson(res, { js: { data: { msgs: 0, additional_services_on: '1' }, count: 0 } });
    }

    if (type === 'itv') {
      if (action === 'get_genres') {
        return sendJson(res, {
          js: [
            { id: '*', title: 'All', alias: 'all', number: 0, censored: 0 },
            { id: '1', title: 'KPTV Test Loops', alias: 'kptv', number: 1, censored: 0 },
          ],
        });
      }
      if (action === 'get_all_channels' || action === 'get_ordered_list') {
        const page = Number(params.get('p') || 1);
        return sendJson(res, {
          js: {
            total_items: channels.length,
            max_page_items: channels.length,
            cur_page: page,
            selected_item: 0,
            data: page > 1 ? [] : channels,
          },
        });
      }
      if (action === 'create_link') {
        const cmd = params.get('cmd') || '';
        const found = channels.find(c =>
          cmd === c.cmd ||
          cmd === c.cmd.slice(7) ||
          cmd.endsWith(`/stream/${c.xmltv_id}/index.m3u8`)
        ) || channels[0];
        return sendJson(res, {
          js: {
            id: found.id,
            ch_id: found.id,
            cmd: found.cmd,
            streamer_id: 1,
            link_id: found.id,
            error: '',
          },
        });
      }
      if (action === 'get_short_epg') {
        return sendJson(res, {
          js: {
            data: [
              { id: '1', name: 'Continuous KPTV Loop', time: '00:00', time_to: '23:59', duration: 86400 },
            ],
          },
        });
      }
    }

    return sendJson(res, { js: [] });
  }

  async function handleRequest(req, res) {
    try {
      const cfg = getConfig();
      stats.requests++;
      stats.lastActivity = new Date().toISOString();

      const hostHeader = req.headers.host || `${actualHost}:${actualPort}`;
      const origin = `http://${hostHeader}`;
      const url = new URL(req.url || '/', origin);
      const pathname = url.pathname;

      if (pathname === '/health') {
        return sendJson(res, { ok: true, service: 'kptv-stalker-mock', origin, stats });
      }

      if (isStalkerApiPath(pathname, url.searchParams)) {
        return await handleStalkerApi(req, res, url, cfg, origin);
      }

      const artMatch = /^\/art\/(ridge|tide|orbit)\.jpg$/.exec(pathname);
      if (artMatch) {
        const bytes = await readFile(new URL(`${artMatch[1]}/poster.jpg`, MEDIA_ROOT));
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
      }

      const playlistMatch = /^\/stream\/(ridge|tide|orbit)\/index\.m3u8$/.exec(pathname);
      if (playlistMatch) {
        stats.streamHits++;
        const slug = playlistMatch[1];
        const m3u8 = livePlaylist(slug, performance.now() - startedAt)
          .replaceAll(`/sample/${slug}/`, `/stream/${slug}/`);
        return sendText(res, m3u8, 'application/vnd.apple.mpegurl', 200);
      }

      const partMatch = /^\/stream\/(ridge|tide|orbit)\/(part0[0-4]\.ts)$/.exec(pathname);
      if (partMatch) {
        stats.streamHits++;
        const bytes = await readFile(new URL(`${partMatch[1]}/${partMatch[2]}`, MEDIA_ROOT));
        res.writeHead(200, {
          'Content-Type': 'video/mp2t',
          'Content-Length': String(bytes.length),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        });
        return res.end(req.method === 'HEAD' ? undefined : bytes);
      }

      if (isPortalLanding(pathname)) {
        const macInfo = extractMacFromRequest(req.headers, url.searchParams);
        const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${cfg.mockSource.portalName}</title>
<style>body{font-family:system-ui,sans-serif;background:#101114;color:#f5f5f7;padding:32px;line-height:1.6}code{background:#1d1f26;padding:3px 7px;border-radius:6px;color:#ffa380}</style></head>
<body>
<h1>${cfg.mockSource.portalName}</h1>
<p>Mock Stalker/Ministra source server is running at <code>${origin}</code>.</p>
<p>Detected MAC: <code>${macInfo.mac || macInfo.raw || 'none'}</code> (via <code>${macInfo.source}</code>)</p>
<p>API endpoints: <code>${origin}/portal.php</code> · <code>${origin}/stalker_portal/server/load.php</code></p>
</body></html>`;
        return sendText(res, html, 'text/html; charset=utf-8', 200);
      }

      sendJson(res, { error: 'Not found on KPTV Stalker Mock', path: pathname }, 404);
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, { error: error.message || 'Mock source server error' }, 500);
      } else {
        res.destroy();
      }
    }
  }

  async function start() {
    const cfg = getConfig().mockSource;
    if (server) await stop();
    const s = createServer(handleRequest);
    s.listen(cfg.port, cfg.host);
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

  function status() {
    const running = Boolean(server && server.listening);
    const displayHost = actualHost === '0.0.0.0' ? '127.0.0.1' : actualHost;
    return {
      running,
      host: actualHost,
      port: actualPort,
      origin: running ? `http://${displayHost}:${actualPort}` : null,
      stats: { ...stats, activeTokens: tokens.size },
    };
  }

  return { start, stop, status };
}
