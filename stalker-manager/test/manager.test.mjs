import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  extractMacFromRequest,
  formatMacValue,
  normalizeMac,
  parseSourceUrl,
  setCookieMac,
} from '../config.mjs';
import { startManager } from '../server.mjs';
import { extractStreamUrl, rewriteHlsManifest } from '../simulator.mjs';

test('MAC normalization, cookie formatting, and extraction handle Stalker formats', () => {
  assert.equal(normalizeMac('00-1a-79-aa-bb-cc'), '00:1A:79:AA:BB:CC');
  assert.equal(normalizeMac('00%3A1a%3A79%3A01%3A02%3A03'), '00:1A:79:01:02:03');
  assert.equal(normalizeMac('001a79010203', { uppercase: false }), '00:1a:79:01:02:03');
  assert.equal(normalizeMac('not-a-mac'), null);

  assert.equal(formatMacValue('00:1a:79:00:00:01', { urlEncode: true, uppercase: true }), '00%3A1A%3A79%3A00%3A00%3A01');
  assert.equal(
    setCookieMac('stb_lang=en; mac=00%3A00%3A00%3A00%3A00%3A00; timezone=UTC', '00:1A:79:00:00:01', { urlEncode: true }),
    'mac=00%3A1A%3A79%3A00%3A00%3A01; stb_lang=en; timezone=UTC'
  );

  const fromCookie = extractMacFromRequest({ cookie: 'stb_lang=en; mac=00%3A1A%3A79%3A00%3A00%3A02' });
  assert.equal(fromCookie.mac, '00:1A:79:00:00:02');
  assert.equal(fromCookie.source, 'cookie');

  const fromQuery = extractMacFromRequest({}, new URLSearchParams('type=stb&mac=02:11:22:33:44:55'));
  assert.equal(fromQuery.mac, '02:11:22:33:44:55');
  assert.equal(fromQuery.source, 'query');
});

test('Full Stalker flow through forwarder to built-in mock rewrites stream URLs and plays HLS', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kptv-mgr-'));
  const configPath = join(dir, 'manager-config.json');
  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      mockSource: { enabled: true, host: '127.0.0.1', port: 0, enforceMacRegistry: true, requireToken: true },
      forwarder: { enabled: true, bindHost: '127.0.0.1', port: 0, rewriteUrls: true },
      mac: { mode: 'passthrough', activeMac: '00:1A:79:00:00:01' },
    },
  });

  try {
    const state = mgr.getState();
    assert.equal(state.mock.running, true);
    assert.equal(state.forwarder.running, true);

    // Run full 5-step Stalker scenario via API with registered active MAC
    const scenRes = await fetch(mgr.url + '/api/test/scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenario: 'full_sequence',
        clientMac: '00:1A:79:00:00:01',
        delivery: 'cookie',
      }),
    });
    assert.equal(scenRes.status, 200);
    const scen = await scenRes.json();
    assert.equal(scen.passed, 5);
    assert.equal(scen.total, 5);

    // Verify URL rewriting kept stream cmd pointed at forwarder, not mock source
    const linkStep = scen.steps[4];
    const cmd = linkStep.json.js.cmd;
    assert.ok(cmd.startsWith(`ffmpeg ${state.forwarder.localOrigin}/stream/`), `Unexpected cmd: ${cmd}`);
    assert.ok(!cmd.includes(state.mock.origin), 'Stream URL should be rewritten from mock origin to forwarder origin');

    // Fetch rewritten HLS playlist and first TS segment through forwarder
    const m3u8Url = cmd.slice('ffmpeg '.length);
    const m3u8Res = await fetch(m3u8Url);
    assert.equal(m3u8Res.status, 200);
    const playlist = await m3u8Res.text();
    assert.match(playlist, /#EXTM3U/);
    const segLine = playlist.split('\n').find(l => l.includes('.ts'));
    assert.ok(segLine);
    const segRes = await fetch(new URL(segLine.trim(), m3u8Url));
    assert.equal(segRes.status, 200);
    assert.ok((await segRes.arrayBuffer()).byteLength > 1000);

    // Revoked MAC should be denied by mock source (403)
    const deniedRes = await fetch(mgr.url + '/api/test/scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenario: 'handshake',
        clientMac: '02:AA:BB:CC:DD:03',
        delivery: 'cookie',
      }),
    });
    const denied = await deniedRes.json();
    assert.equal(denied.steps[0].status, 403);
  } finally {
    await mgr.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('MAC fallback, override, and forwarder access guard policies work as configured', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kptv-mac-'));
  const configPath = join(dir, 'manager-config.json');

  // Spin up a custom echo upstream server to inspect exact headers & query received
  const received = [];
  const customUpstream = createServer((req, res) => {
    received.push({ url: req.url, headers: { ...req.headers } });
    const body = JSON.stringify({
      js: {
        echo_cookie: req.headers.cookie || null,
        echo_url: req.url,
        echo_diag_client: req.headers['x-kptv-client-mac'] || null,
        echo_diag_fwd: req.headers['x-kptv-forwarded-mac'] || null,
        cmd: `ffmpeg http://${req.headers.host}/live/ch1.m3u8`,
      },
    });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(body);
  });
  customUpstream.listen(0, '127.0.0.1');
  await once(customUpstream, 'listening');
  const upstreamPort = customUpstream.address().port;

  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      source: {
        mode: 'custom',
        url: `http://127.0.0.1:${upstreamPort}`,
        apiPath: '/portal.php',
      },
      mockSource: { enabled: false, host: '127.0.0.1', port: 0 },
      forwarder: { enabled: true, bindHost: '127.0.0.1', port: 0, rewriteUrls: true },
      mac: {
        mode: 'fallback',
        activeMac: '00:1A:79:00:00:01',
        sendInCookie: true,
        sendInQuery: true,
        urlEncodeCookie: true,
        uppercase: true,
        addDiagnosticHeader: true,
        enforceAllowedMacs: false,
      },
    },
  });

  try {
    const fwdOrigin = mgr.getState().forwarder.localOrigin;

    // 1. Fallback mode with NO client MAC -> injects Active MAC
    const r1 = await fetch(`${fwdOrigin}/portal.php?type=stb&action=handshake`);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.ok(j1.js.echo_cookie.includes('mac=00%3A1A%3A79%3A00%3A00%3A01'));
    assert.ok(j1.js.echo_url.includes('mac=00%3A1A%3A79%3A00%3A00%3A01'));
    assert.equal(j1.js.echo_diag_fwd, '00:1A:79:00:00:01');
    // cmd URL rewritten to forwarder origin
    assert.equal(j1.js.cmd, `ffmpeg ${fwdOrigin}/live/ch1.m3u8`);

    // 2. Fallback mode WITH client MAC -> preserves client MAC
    const r2 = await fetch(`${fwdOrigin}/portal.php?type=stb&action=handshake`, {
      headers: { cookie: 'mac=00%3A1A%3A79%3A00%3A00%3A02; stb_lang=en' },
    });
    const j2 = await r2.json();
    assert.ok(j2.js.echo_cookie.includes('mac=00%3A1A%3A79%3A00%3A00%3A02'));
    assert.ok(j2.js.echo_cookie.includes('stb_lang=en'));

    // 3. Switch to Override mode via REST API
    const upd = await fetch(mgr.url + '/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mac: { mode: 'override', activeMac: '00:1A:79:00:00:01' } }),
    });
    assert.equal(upd.status, 200);

    const r3 = await fetch(`${fwdOrigin}/portal.php?type=stb&action=get_profile`, {
      headers: { cookie: 'mac=00%3A1A%3A79%3A00%3A00%3A02' },
    });
    const j3 = await r3.json();
    assert.ok(j3.js.echo_cookie.includes('mac=00%3A1A%3A79%3A00%3A00%3A01'));
    assert.equal(j3.js.echo_diag_client, '00:1A:79:00:00:02');
    assert.equal(j3.js.echo_diag_fwd, '00:1A:79:00:00:01');

    // 4. Enable Forwarder MAC Guard -> blocks unregistered/revoked incoming MAC before hitting upstream
    const beforeCount = received.length;
    await fetch(mgr.url + '/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mac: { enforceAllowedMacs: true } }),
    });

    const rBlocked = await fetch(`${fwdOrigin}/portal.php?type=stb&action=handshake`, {
      headers: { cookie: 'mac=02%3ADE%3AAD%3ABE%3AEF%3A99' },
    });
    assert.equal(rBlocked.status, 403);
    assert.equal(received.length, beforeCount, 'Blocked request must not reach custom upstream');

    // Active registered MAC still passes
    const rAllowed = await fetch(`${fwdOrigin}/portal.php?type=stb&action=handshake`, {
      headers: { cookie: 'mac=00%3A1A%3A79%3A00%3A00%3A02' },
    });
    assert.equal(rAllowed.status, 200);
    assert.equal(received.length, beforeCount + 1);

    // 5. Verify traffic log captured everything
    const logRes = await fetch(mgr.url + '/api/logs');
    const { logs } = await logRes.json();
    assert.ok(logs.length >= 5);
    assert.ok(logs.some(l => l.macAction === 'blocked' && l.status === 403));
  } finally {
    await mgr.close();
    customUpstream.close();
    customUpstream.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Management API supports MAC profile CRUD, presets, connection probe, and UI serving', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kptv-api-'));
  const configPath = join(dir, 'manager-config.json');
  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      mockSource: { enabled: true, host: '127.0.0.1', port: 0 },
      forwarder: { enabled: true, bindHost: '127.0.0.1', port: 0 },
    },
  });

  try {
    // UI loads cleanly
    const htmlRes = await fetch(mgr.url + '/');
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Stalker \/ Ministra Manager/);

    // Add MAC profile
    const addRes = await fetch(mgr.url + '/api/mac/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'Bedroom Box',
        mac: '00-1a-79-11-22-33',
        status: 'active',
        setActive: true,
      }),
    });
    assert.equal(addRes.status, 201);
    const added = await addRes.json();
    assert.equal(added.config.mac.activeMac, '00:1A:79:11:22:33');
    const profile = added.config.mac.profiles.find(p => p.mac === '00:1A:79:11:22:33');
    assert.ok(profile);

    // Save preset
    const presetRes = await fetch(mgr.url + '/api/presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Bedroom Override Test' }),
    });
    assert.equal(presetRes.status, 201);
    const withPreset = await presetRes.json();
    const presetId = withPreset.config.presets[0].id;

    // Connection probe checks both direct and via forwarder
    const probeRes = await fetch(mgr.url + '/api/test/connection', { method: 'POST' });
    assert.equal(probeRes.status, 200);
    const probe = await probeRes.json();
    assert.equal(probe.direct.status, 200);
    assert.equal(probe.viaForwarder.status, 200);

    // Delete profile then restore via preset
    await fetch(`${mgr.url}/api/mac/profiles/${profile.id}`, { method: 'DELETE' });
    const applyRes = await fetch(`${mgr.url}/api/presets/${presetId}/apply`, { method: 'POST' });
    assert.equal(applyRes.status, 200);
    const restored = await applyRes.json();
    assert.equal(restored.config.mac.activeMac, '00:1A:79:11:22:33');
  } finally {
    await mgr.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Source server URL accepts full domain URLs, HTTPS/HTTP without ports, bare hostnames, and portal paths', async () => {
  const httpsDomain = parseSourceUrl('https://portal.example.com');
  assert.equal(httpsDomain.url, 'https://portal.example.com');
  assert.equal(httpsDomain.origin, 'https://portal.example.com');
  assert.equal(httpsDomain.basePath, '');

  const bareWithC = parseSourceUrl('tv.myserver.com/c/');
  assert.equal(bareWithC.url, 'http://tv.myserver.com/c/');
  assert.equal(bareWithC.origin, 'http://tv.myserver.com');
  assert.equal(bareWithC.detectedPortalPath, '/c/');
  assert.equal(bareWithC.detectedApiPath, '/portal.php');

  const ministraFull = parseSourceUrl('https://tv.myserver.com/stalker_portal/c/');
  assert.equal(ministraFull.origin, 'https://tv.myserver.com');
  assert.equal(ministraFull.detectedPortalPath, '/stalker_portal/c/');
  assert.equal(ministraFull.detectedApiPath, '/stalker_portal/server/load.php');

  const customMount = parseSourceUrl('https://tv.myserver.com/myiptv/c/');
  assert.equal(customMount.origin, 'https://tv.myserver.com');
  assert.equal(customMount.basePath, '/myiptv');
  assert.equal(customMount.detectedPortalPath, '/myiptv/c/');
  assert.equal(customMount.detectedApiPath, '/myiptv/server/load.php');

  const directPhp = parseSourceUrl('https://tv.myserver.com/custom/portal.php');
  assert.equal(directPhp.detectedApiPath, '/custom/portal.php');
  assert.equal(directPhp.basePath, '/custom');

  // Verify saving a domain URL without protocol via PUT /api/config works cleanly
  const dir = await mkdtemp(join(tmpdir(), 'kptv-url-'));
  const configPath = join(dir, 'manager-config.json');
  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      mockSource: { enabled: false, host: '127.0.0.1', port: 0 },
      forwarder: { enabled: false, bindHost: '127.0.0.1', port: 0 },
    },
  });
  try {
    const res = await fetch(mgr.url + '/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: {
          mode: 'custom',
          url: 'https://portal.example.com/stalker_portal/c/',
        },
      }),
    });
    assert.equal(res.status, 200);
    const updated = await res.json();
    assert.equal(updated.config.source.url, 'https://portal.example.com/stalker_portal/c/');
    assert.equal(updated.effectiveSource.origin, 'https://portal.example.com');
  } finally {
    await mgr.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('DynDNS redirector URL resolves target host, rewrites stream URLs, and auto-recovers when target host rotates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kptv-dyn-'));
  const configPath = join(dir, 'manager-config.json');

  // Helper to create a lightweight Stalker target backend that identifies itself by label
  const makeTarget = async label => {
    const srv = createServer((req, res) => {
      const host = req.headers.host;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        js: {
          backend: label,
          path: req.url,
          cookie: req.headers.cookie || null,
          cmd: `ffmpeg http://${host}/live/${label}.m3u8`,
        },
      }));
    });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    return { server: srv, port: srv.address().port };
  };

  const target1 = await makeTarget('host-A');
  const target2 = await makeTarget('host-B');
  let activeRedirectLocation = `http://127.0.0.1:${target1.port}/stalker_portal/c/`;

  // Mock DynDNS redirector server (always configured as the single stable entry URL)
  const redirector = createServer((req, res) => {
    res.writeHead(302, { Location: activeRedirectLocation }).end();
  });
  redirector.listen(0, '127.0.0.1');
  await once(redirector, 'listening');
  const redirectorPort = redirector.address().port;

  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      source: {
        mode: 'custom',
        url: `http://127.0.0.1:${redirectorPort}`,
        followRedirects: true,
        redirectCacheSeconds: 300,
      },
      mockSource: { enabled: false, host: '127.0.0.1', port: 0 },
      forwarder: { enabled: true, bindHost: '127.0.0.1', port: 0, rewriteUrls: true },
      mac: { mode: 'override', activeMac: '00:1A:79:00:00:01', urlEncodeCookie: true },
    },
  });

  try {
    const fwdOrigin = mgr.getState().forwarder.localOrigin;

    // 1. Resolve via API and apply detected Stalker paths from the redirect target
    const resolveRes = await fetch(mgr.url + '/api/source/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ applyPaths: true }),
    });
    assert.equal(resolveRes.status, 200);
    const { resolved, state: resolvedState } = await resolveRes.json();
    assert.equal(resolved.redirected, true);
    assert.equal(resolved.origin, `http://127.0.0.1:${target1.port}`);
    assert.equal(resolvedState.config.source.portalPath, '/stalker_portal/c/');
    assert.equal(resolvedState.config.source.apiPath, '/stalker_portal/server/load.php');

    // 2. Forwarded Stalker API call hits target1 and rewrites cmd back to forwarder origin
    const r1 = await fetch(`${fwdOrigin}/stalker_portal/server/load.php?type=stb&action=handshake`);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.js.backend, 'host-A');
    assert.ok(j1.js.cookie.includes('mac=00%3A1A%3A79%3A00%3A00%3A01'));
    assert.equal(j1.js.cmd, `ffmpeg ${fwdOrigin}/live/host-A.m3u8`);

    // 3. Simulate DynDNS host rotation: target1 goes offline and redirector points to target2
    target1.server.close();
    target1.server.closeAllConnections();
    activeRedirectLocation = `http://127.0.0.1:${target2.port}/stalker_portal/c/`;

    // Without touching any config, the forwarder auto-re-resolves the redirector and reaches host-B!
    const r2 = await fetch(`${fwdOrigin}/stalker_portal/server/load.php?type=stb&action=get_profile`);
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.js.backend, 'host-B');
    assert.equal(j2.js.cmd, `ffmpeg ${fwdOrigin}/live/host-B.m3u8`);
  } finally {
    await mgr.close();
    redirector.close();
    redirector.closeAllConnections();
    target1.server.close();
    target1.server.closeAllConnections();
    target2.server.close();
    target2.server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Forwarder publicUrl and reverse-proxy headers rewrite external URLs while keeping loopback working', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kptv-pub-'));
  const configPath = join(dir, 'manager-config.json');
  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      mockSource: { enabled: true, host: '127.0.0.1', port: 0, enforceMacRegistry: false },
      forwarder: {
        enabled: true,
        bindHost: '127.0.0.1',
        port: 0,
        publicUrl: 'https://mybox.dynu.example',
        trustProxy: true,
        rewriteUrls: true,
      },
    },
  });

  try {
    const st = mgr.getState();
    assert.equal(st.forwarder.listenUrls[0].isPublic, true);
    assert.equal(st.forwarder.listenUrls[0].portalUrl, 'https://mybox.dynu.example/stalker_portal/c/');

    // External request (via Cloudflare Tunnel / reverse proxy) gets rewritten to publicUrl
    const extRes = await fetch(`${st.forwarder.localOrigin}/stalker_portal/server/load.php?type=itv&action=create_link`, {
      headers: {
        'x-forwarded-host': 'mybox.dynu.example',
        'x-forwarded-proto': 'https',
        'cf-connecting-ip': '198.51.100.42',
        'x-forwarded-for': '203.0.113.10',
        'cdn-loop': 'cloudflare',
        'cf-ray': '1234567890-YYZ',
      },
    });
    assert.equal(extRes.status, 200);
    const extJson = await extRes.json();
    assert.ok(extJson.js.cmd.startsWith('ffmpeg https://mybox.dynu.example/stream/'));

    // Direct local 127.0.0.1 request still rewrites to localOrigin for local testing
    const localRes = await fetch(`${st.forwarder.localOrigin}/stalker_portal/server/load.php?type=itv&action=create_link`);
    const localJson = await localRes.json();
    assert.ok(localJson.js.cmd.startsWith(`ffmpeg ${st.forwarder.localOrigin}/stream/`));

    // Verify Live Traffic recorded CF-Connecting-IP and stripped cdn-loop/cf-ray before forwarding upstream
    const logsRes = await fetch(mgr.url + '/api/logs');
    const { logs } = await logsRes.json();
    const cfLog = logs.find(l => l.clientIp === '198.51.100.42');
    assert.ok(cfLog, 'Expected CF-Connecting-IP to be captured as clientIp');
    assert.equal(cfLog.forwardedHeaders['cdn-loop'], undefined);
    assert.equal(cfLog.forwardedHeaders['cf-ray'], undefined);
    assert.equal(cfLog.forwardedHeaders['cf-connecting-ip'], undefined);
  } finally {
    await mgr.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('MAG Simulator connects, tunes HLS streams through the forwarder, rewrites manifests, and serves logos', async () => {
  assert.equal(extractStreamUrl('ffmpeg http://127.0.0.1:8796/stream/ridge/index.m3u8'), 'http://127.0.0.1:8796/stream/ridge/index.m3u8');
  assert.equal(extractStreamUrl('ffrt2 https://tv.example.com/live/1.ts'), 'https://tv.example.com/live/1.ts');

  const rewritten = rewriteHlsManifest(
    '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.0,\npart00.ts\n',
    'http://127.0.0.1:8796/stream/ridge/index.m3u8',
    (url, isSeg) => `/proxy?u=${encodeURIComponent(url)}&seg=${isSeg}`
  );
  assert.match(rewritten, /URI="\/proxy\?u=http%3A%2F%2F127\.0\.0\.1%3A8796%2Fstream%2Fridge%2Finit\.mp4&seg=true"/);
  assert.match(rewritten, /\/proxy\?u=http%3A%2F%2F127\.0\.0\.1%3A8796%2Fstream%2Fridge%2Fpart00\.ts&seg=true/);

  const dir = await mkdtemp(join(tmpdir(), 'kptv-sim-'));
  const configPath = join(dir, 'manager-config.json');
  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      mockSource: { enabled: true, host: '127.0.0.1', port: 0, enforceMacRegistry: true, requireToken: true },
      forwarder: { enabled: true, bindHost: '127.0.0.1', port: 0, rewriteUrls: true },
      mac: { mode: 'passthrough', activeMac: '00:1A:79:00:00:01' },
    },
  });

  try {
    // 1. Boot MAG Simulator
    const bootRes = await fetch(mgr.url + '/api/sim/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mac: '00:1A:79:00:00:01', stbModel: 'MAG254', delivery: 'cookie' }),
    });
    assert.equal(bootRes.status, 200);
    const boot = await bootRes.json();
    assert.equal(boot.connected, true);
    assert.equal(boot.hasToken, true);
    assert.equal(boot.channels.length, 3);
    assert.equal(boot.bootLog.length, 4);
    assert.ok(boot.bootLog.every(b => b.ok));

    // 2. Tune first channel
    const first = boot.channels[0];
    const tuneRes = await fetch(mgr.url + '/api/sim/tune', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: boot.sessionId, channelId: first.id }),
    });
    assert.equal(tuneRes.status, 200);
    const tuned = await tuneRes.json();
    assert.ok(tuned.playUrl.startsWith('/api/sim/stream/'));
    assert.ok(tuned.streamUrl.includes('/stream/ridge/index.m3u8'));

    // 3. Probe stream format -> HLS 200
    const probeRes = await fetch(mgr.url + tuned.probeUrl);
    assert.equal(probeRes.status, 200);
    const probe = await probeRes.json();
    assert.equal(probe.ok, true);
    assert.equal(probe.format, 'hls');

    // 4. Fetch rewritten HLS playlist and play first segment via local relay
    const m3u8Res = await fetch(mgr.url + tuned.playUrl);
    assert.equal(m3u8Res.status, 200);
    const m3u8 = await m3u8Res.text();
    const segUrl = m3u8.split('\n').find(l => l.startsWith('/api/sim/stream/'));
    assert.ok(segUrl, 'Expected rewritten segment path in HLS manifest');
    const segRes = await fetch(mgr.url + segUrl.trim());
    assert.equal(segRes.status, 200);
    assert.ok((await segRes.arrayBuffer()).byteLength > 1000);

    // 5. Channel logo proxy serves JPEG cleanly
    assert.ok(first.logoUrl);
    const logoRes = await fetch(mgr.url + first.logoUrl);
    assert.equal(logoRes.status, 200);
    assert.match(logoRes.headers.get('content-type') || '', /image\/jpeg/);
  } finally {
    await mgr.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Manager UI still starts with a warning if a saved bind host is unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kptv-warn-'));
  const configPath = join(dir, 'manager-config.json');
  const mgr = await startManager({
    port: 0,
    configPath,
    allowZeroPorts: true,
    initialConfig: {
      mockSource: { enabled: true, host: '203.0.113.1', port: 8797 },
      forwarder: { enabled: false, bindHost: '127.0.0.1', port: 0 },
    },
  });
  try {
    const state = mgr.getState();
    assert.equal(state.mock.running, false);
    assert.ok(state.startupWarnings.length >= 1);
    assert.match(state.startupWarnings[0], /203\.0\.113\.1:8797/);
  } finally {
    await mgr.close();
    await rm(dir, { recursive: true, force: true });
  }
});




