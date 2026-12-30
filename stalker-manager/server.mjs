import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  createDefaultConfig,
  DEFAULT_CONFIG_PATH,
  listNetworkInterfaces,
  loadConfig,
  normalizeMac,
  PROFILE_STATUSES,
  randomTestMac,
  saveConfig,
  validateConfig,
} from './config.mjs';
import { createForwarderController, resolveEffectiveSource } from './forwarder.mjs';
import { createMockStalkerController } from './mock-stalker.mjs';
import { runStalkerScenario, testConnectivity } from './scenarios.mjs';
import { createSimulatorController } from './simulator.mjs';

const STATIC_ASSETS = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.css', ['public/app.css', 'text/css; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/mark.svg', ['../browser-prototype/public/mark.svg', 'image/svg+xml']],
  ['/hls.js', ['../browser-prototype/node_modules/hls.js/dist/hls.min.js', 'text/javascript; charset=utf-8']],
]);

function sendJson(res, payload, status = 200) {
  const body = Buffer.from(JSON.stringify(payload, null, 2));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('JSON payload too large.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Expected a JSON object.');
  }
  return parsed;
}

function isLocalAdminRequest(req, port) {
  const remote = req.socket.remoteAddress || '';
  if (remote !== '127.0.0.1' && remote !== '::ffff:127.0.0.1' && remote !== '::1') return false;
  const host = req.headers.host || '';
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin) {
      const allowed = new Set([
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`,
        ...(host ? [`http://${host}`, `https://${host}`] : []),
      ]);
      if (!allowed.has(origin)) return false;
    }
  }
  return true;
}

export async function startManager({
  port = Number(process.env.KPTV_MANAGER_PORT || 8798),
  configPath = DEFAULT_CONFIG_PATH,
  initialConfig = null,
  allowZeroPorts = false,
} = {}) {
  let config = initialConfig
    ? validateConfig(initialConfig, createDefaultConfig(), { allowZeroPorts })
    : await loadConfig(configPath);

  const sseClients = new Set();

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const mock = createMockStalkerController(() => config);
  const forwarder = createForwarderController(
    () => config,
    () => mock.status(),
    entry => broadcast('log', entry)
  );
  const simulator = createSimulatorController(
    () => config,
    () => forwarder.status()
  );
  const startupWarnings = [];

  function buildState() {
    const mockStatus = mock.status();
    const forwarderStatus = forwarder.status();
    return {
      config,
      interfaces: listNetworkInterfaces(),
      effectiveSource: resolveEffectiveSource(config, mockStatus),
      resolvedSource: forwarder.getResolvedSource(),
      mock: mockStatus,
      forwarder: forwarderStatus,
      startupWarnings: startupWarnings.slice(),
      recentLogs: forwarder.getLogs().slice(0, 50),
    };
  }

  async function applyConfigUpdate(nextConfig) {
    const prev = config;
    config = nextConfig;
    await saveConfig(config, configPath);

    if (
      prev.source.mode !== config.source.mode ||
      prev.source.url !== config.source.url ||
      prev.source.followRedirects !== config.source.followRedirects
    ) {
      forwarder.clearResolvedCache();
    }

    // Reconcile mock source lifecycle
    const mockBindingChanged =
      prev.mockSource.host !== config.mockSource.host ||
      prev.mockSource.port !== config.mockSource.port;
    if (!config.mockSource.enabled) {
      await mock.stop();
    } else if (!mock.status().running || mockBindingChanged) {
      await mock.start();
    }

    // Reconcile forwarder lifecycle
    const fwdBindingChanged =
      prev.forwarder.bindHost !== config.forwarder.bindHost ||
      prev.forwarder.port !== config.forwarder.port;
    if (!config.forwarder.enabled) {
      await forwarder.stop();
    } else if (!forwarder.status().running || fwdBindingChanged) {
      await forwarder.restart();
    }

    const state = buildState();
    broadcast('state', state);
    return state;
  }

  let actualAdminPort = port;
  const adminServer = createServer(async (req, res) => {
    try {
      if (!isLocalAdminRequest(req, actualAdminPort)) {
        return sendJson(res, { error: 'Management console only accepts local requests.' }, 403);
      }

      const url = new URL(req.url || '/', `http://127.0.0.1:${actualAdminPort}`);
      const path = url.pathname;

      // SSE stream for live traffic & state updates
      if (req.method === 'GET' && path === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`event: state\ndata: ${JSON.stringify(buildState())}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      // REST API routes
      if (path.startsWith('/api/')) {
        if (req.method === 'GET' && path === '/api/state') {
          return sendJson(res, buildState());
        }

        if (req.method === 'GET' && path === '/api/logs') {
          return sendJson(res, { logs: forwarder.getLogs() });
        }

        if (req.method === 'DELETE' && path === '/api/logs') {
          forwarder.clearLogs();
          broadcast('logs_cleared', {});
          return sendJson(res, { ok: true, logs: [] });
        }

        if (req.method === 'POST' && path === '/api/stats/reset') {
          forwarder.resetStats();
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'PUT' && path === '/api/config') {
          const body = await readJsonBody(req);
          const validated = validateConfig(body, config, { allowZeroPorts });
          const state = await applyConfigUpdate(validated);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/config/reset') {
          const defaults = createDefaultConfig();
          const state = await applyConfigUpdate(defaults);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/forwarder/start') {
          config.forwarder.enabled = true;
          await saveConfig(config, configPath);
          await forwarder.start();
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/forwarder/stop') {
          config.forwarder.enabled = false;
          await saveConfig(config, configPath);
          await forwarder.stop();
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/forwarder/restart') {
          config.forwarder.enabled = true;
          await saveConfig(config, configPath);
          await forwarder.restart();
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/mock/start') {
          config.mockSource.enabled = true;
          await saveConfig(config, configPath);
          await mock.start();
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/mock/stop') {
          config.mockSource.enabled = false;
          await saveConfig(config, configPath);
          await mock.stop();
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/mac/generate') {
          const body = await readJsonBody(req);
          const prefix = body.kind === 'local' ? '02:00:00' : '00:1A:79';
          return sendJson(res, { mac: randomTestMac(prefix) });
        }

        if (req.method === 'POST' && path === '/api/mac/active') {
          const body = await readJsonBody(req);
          const normalized = normalizeMac(body.mac);
          if (!normalized) return sendJson(res, { error: 'Invalid MAC address format.' }, 400);
          config.mac.activeMac = normalized;
          await saveConfig(config, configPath);
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/mac/profiles') {
          const body = await readJsonBody(req);
          const mac = normalizeMac(body.mac);
          if (!mac) return sendJson(res, { error: 'Enter a valid MAC address (e.g. 00:1A:79:12:34:56).' }, 400);
          if (config.mac.profiles.some(p => p.mac === mac)) {
            return sendJson(res, { error: `MAC ${mac} already exists in profiles.` }, 409);
          }
          const profile = {
            id: randomUUID().slice(0, 12),
            label: String(body.label || mac).trim().slice(0, 80) || mac,
            mac,
            status: PROFILE_STATUSES.includes(body.status) ? body.status : 'active',
            notes: String(body.notes || '').trim().slice(0, 200),
          };
          config.mac.profiles.push(profile);
          if (body.setActive) config.mac.activeMac = mac;
          await saveConfig(config, configPath);
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state, 201);
        }

        const profileMatch = /^\/api\/mac\/profiles\/([^/]+)$/.exec(path);
        if (profileMatch) {
          const id = decodeURIComponent(profileMatch[1]);
          const idx = config.mac.profiles.findIndex(p => p.id === id);
          if (idx < 0) return sendJson(res, { error: 'MAC profile not found.' }, 404);

          if (req.method === 'DELETE') {
            config.mac.profiles.splice(idx, 1);
            await saveConfig(config, configPath);
            const state = buildState();
            broadcast('state', state);
            return sendJson(res, state);
          }
          if (req.method === 'PUT') {
            const body = await readJsonBody(req);
            const current = config.mac.profiles[idx];
            const nextMac = body.mac !== undefined ? normalizeMac(body.mac) : current.mac;
            if (!nextMac) return sendJson(res, { error: 'Invalid MAC address.' }, 400);
            if (nextMac !== current.mac && config.mac.profiles.some(p => p.mac === nextMac)) {
              return sendJson(res, { error: `MAC ${nextMac} already exists.` }, 409);
            }
            config.mac.profiles[idx] = {
              ...current,
              label: body.label !== undefined ? String(body.label).trim().slice(0, 80) || nextMac : current.label,
              mac: nextMac,
              status: PROFILE_STATUSES.includes(body.status) ? body.status : current.status,
              notes: body.notes !== undefined ? String(body.notes).trim().slice(0, 200) : current.notes,
            };
            await saveConfig(config, configPath);
            const state = buildState();
            broadcast('state', state);
            return sendJson(res, state);
          }
        }

        if (req.method === 'POST' && path === '/api/presets') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim().slice(0, 60);
          if (!name) return sendJson(res, { error: 'Preset name is required.' }, 400);
          const preset = {
            id: randomUUID().slice(0, 12),
            name,
            savedAt: new Date().toISOString(),
            snapshot: {
              source: structuredClone(config.source),
              mockSource: structuredClone(config.mockSource),
              forwarder: structuredClone(config.forwarder),
              mac: structuredClone(config.mac),
            },
          };
          config.presets = [preset, ...config.presets.filter(p => p.name !== name)].slice(0, 25);
          await saveConfig(config, configPath);
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state, 201);
        }

        const presetApply = /^\/api\/presets\/([^/]+)\/apply$/.exec(path);
        if (req.method === 'POST' && presetApply) {
          const id = decodeURIComponent(presetApply[1]);
          const preset = config.presets.find(p => p.id === id);
          if (!preset) return sendJson(res, { error: 'Preset not found.' }, 404);
          const merged = validateConfig({ ...preset.snapshot, presets: config.presets }, config, { allowZeroPorts });
          const state = await applyConfigUpdate(merged);
          return sendJson(res, state);
        }

        const presetDel = /^\/api\/presets\/([^/]+)$/.exec(path);
        if (req.method === 'DELETE' && presetDel) {
          const id = decodeURIComponent(presetDel[1]);
          config.presets = config.presets.filter(p => p.id !== id);
          await saveConfig(config, configPath);
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, state);
        }

        if (req.method === 'POST' && path === '/api/source/resolve') {
          const body = await readJsonBody(req);
          const resolved = await forwarder.resolveSourceNow({ force: true });
          if (body.applyPaths && resolved && !resolved.error) {
            let changed = false;
            if (resolved.detectedPortalPath) {
              config.source.portalPath = resolved.detectedPortalPath;
              changed = true;
            }
            if (resolved.detectedApiPath) {
              config.source.apiPath = resolved.detectedApiPath;
              changed = true;
            }
            if (changed) await saveConfig(config, configPath);
          }
          const state = buildState();
          broadcast('state', state);
          return sendJson(res, { resolved, state });
        }

        if (req.method === 'POST' && path === '/api/test/connection') {
          const result = await testConnectivity({
            cfg: config,
            forwarderStatus: forwarder.status(),
            mockStatus: mock.status(),
            resolveSourceNow: opts => forwarder.resolveSourceNow(opts),
          });
          broadcast('state', buildState());
          return sendJson(res, result);
        }

        if (req.method === 'POST' && path === '/api/test/scenario') {
          const body = await readJsonBody(req);
          const result = await runStalkerScenario({
            cfg: config,
            forwarderStatus: forwarder.status(),
            scenario: body.scenario || 'full_sequence',
            clientMac: body.clientMac || '',
            delivery: body.delivery || 'cookie',
            customPath: body.customPath || '',
          });
          return sendJson(res, result);
        }

        // MAG Simulator routes
        if (req.method === 'POST' && path === '/api/sim/connect') {
          const body = await readJsonBody(req);
          const result = await simulator.connect({
            mac: body.mac || '',
            stbModel: body.stbModel || 'MAG254',
            delivery: body.delivery || 'cookie',
          });
          return sendJson(res, result);
        }

        if (req.method === 'POST' && path === '/api/sim/tune') {
          const body = await readJsonBody(req);
          const result = await simulator.tune({
            sessionId: body.sessionId || null,
            channelId: body.channelId || null,
            cmd: body.cmd || '',
            mac: body.mac || '',
            delivery: body.delivery || 'cookie',
            skipCreateLink: Boolean(body.skipCreateLink),
          });
          return sendJson(res, result);
        }

        const probeMatch = /^\/api\/sim\/probe\/([a-f0-9]+)$/.exec(path);
        if (req.method === 'GET' && probeMatch) {
          return sendJson(res, await simulator.probeStream(probeMatch[1]));
        }

        const streamMatch = /^\/api\/sim\/stream\/([a-f0-9]+)$/.exec(path);
        if ((req.method === 'GET' || req.method === 'HEAD') && streamMatch) {
          return await simulator.serveStream(streamMatch[1], req, res, url);
        }

        const logoMatch = /^\/api\/sim\/logo\/([^/]+)\/([^/]+)$/.exec(path);
        if (req.method === 'GET' && logoMatch) {
          return await simulator.serveLogo(decodeURIComponent(logoMatch[1]), decodeURIComponent(logoMatch[2]), res);
        }

        return sendJson(res, { error: 'Unknown API route.' }, 404);
      }

      // Static UI assets
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
      );

      if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_ASSETS.has(path)) {
        const [relFile, contentType] = STATIC_ASSETS.get(path);
        try {
          const bytes = await readFile(new URL(relFile, import.meta.url));
          res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': String(bytes.length) });
          return res.end(req.method === 'HEAD' ? undefined : bytes);
        } catch (err) {
          if (path === '/hls.js') {
            const stub = Buffer.from('/* hls.js not installed; run npm --prefix browser-prototype ci --ignore-scripts */\n');
            res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': String(stub.length) });
            return res.end(req.method === 'HEAD' ? undefined : stub);
          }
          throw err;
        }
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    } catch (error) {
      const status = error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError ? 400 : 500;
      if (!res.headersSent) {
        sendJson(res, { error: error.message || 'Manager request failed.' }, status);
      } else {
        res.destroy();
      }
    }
  });

  if (config.mockSource.enabled) {
    try {
      await mock.start();
    } catch (err) {
      startupWarnings.push(`Mock source failed to bind ${config.mockSource.host}:${config.mockSource.port} (${err.code || err.message}). Fix Mock Bind Host/Port in Servers & Routing.`);
    }
  }
  if (config.forwarder.enabled) {
    try {
      await forwarder.start();
    } catch (err) {
      startupWarnings.push(`Forwarder failed to bind ${config.forwarder.bindHost}:${config.forwarder.port} (${err.code || err.message}). Fix Bind Network Interface/Port in Servers & Routing.`);
    }
  }

  adminServer.listen(port, '127.0.0.1');
  await once(adminServer, 'listening');
  actualAdminPort = adminServer.address().port;

  const close = async () => {
    for (const client of sseClients) client.end();
    sseClients.clear();
    await forwarder.stop();
    await mock.stop();
    if (adminServer.listening) {
      adminServer.close();
      adminServer.closeAllConnections();
    }
  };

  return {
    url: `http://127.0.0.1:${actualAdminPort}`,
    port: actualAdminPort,
    mock,
    forwarder,
    getState: buildState,
    close,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const manager = await startManager();
  const state = manager.getState();
  console.log('');
  console.log('KPTV Stalker/Ministra Management Console');
  console.log('  Management UI:     ' + manager.url);
  if (state.forwarder.running) {
    console.log('  Forwarding Server: ' + state.forwarder.listenUrls[0]?.portalUrl);
  }
  if (state.mock.running) {
    console.log('  Mock Source:       ' + state.mock.origin);
  }
  console.log('  Press Ctrl+C to stop all services.');
  console.log('');

  const shutdown = async () => {
    await manager.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
