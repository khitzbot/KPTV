'use strict';

const $ = id => document.getElementById(id);
const all = selector => document.querySelectorAll(selector);

let state = null;
let logs = [];
const openLogIds = new Set();
let toastTimer = null;
let eventSource = null;

const UA_PRESETS = {
  mag254: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3',
  mag322: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG322 stbapp ver: 2 rev: 250 Safari/533.3',
  passthrough: '',
};

const PATH_PRESETS = {
  ministra: { portalPath: '/stalker_portal/c/', apiPath: '/stalker_portal/server/load.php' },
  classic: { portalPath: '/c/', apiPath: '/portal.php' },
  load: { portalPath: '/c/', apiPath: '/server/load.php' },
};

function notify(text) {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

function showBanner(text) {
  const el = $('banner');
  el.textContent = text || '';
  el.hidden = !text;
}

function formatBytes(n) {
  if (!n || n < 1024) return (n || 0) + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString();
}

function statusClass(code) {
  if (!code || code >= 500) return 'danger';
  if (code === 403 || code === 401) return 'danger';
  if (code >= 400) return 'warn';
  return 'ok';
}

function makeEl(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined && text !== null) el.textContent = String(text);
  if (cls) el.className = cls;
  return el;
}

async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    notify(label);
  } catch {
    notify('Copy failed — select and copy manually.');
  }
}

async function api(path, options = {}) {
  showBanner('');
  const init = {
    method: options.method || (options.body !== undefined ? 'POST' : 'GET'),
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  };
  const res = await fetch('/api' + path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

/* Tabs */
function switchTab(tabId) {
  all('.tab').forEach(btn => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  all('.panel-view').forEach(view => {
    view.hidden = view.id !== `view-${tabId}`;
  });
}

all('.tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

/* Rendering */
function renderTopology() {
  const { config, forwarder, effectiveSource, mock } = state;

  // Header status pills
  const pillFwd = $('pillForwarder');
  pillFwd.className = 'pill ' + (forwarder.running ? 'online' : 'offline');
  $('pillForwarderText').textContent = forwarder.running
    ? `Forwarder :${forwarder.port}`
    : 'Forwarder Stopped';

  const pillSrc = $('pillSource');
  const srcOnline = effectiveSource.mode === 'custom' || mock.running;
  pillSrc.className = 'pill ' + (srcOnline ? 'online' : 'offline');
  $('pillSourceText').textContent = effectiveSource.mode === 'mock'
    ? (mock.running ? `Mock Source :${mock.port}` : 'Mock Stopped')
    : `Custom Source`;

  $('btnQuickToggleFwd').textContent = forwarder.running ? 'Stop Forwarder' : 'Start Forwarder';
  $('btnToggleFwd').textContent = forwarder.running ? 'Stop' : 'Start';
  $('fwdStatusChip').textContent = forwarder.running ? `Running on :${forwarder.port}` : 'Stopped';
  $('fwdStatusChip').className = 'status-chip' + (forwarder.running ? ' running' : '');

  // Topology Hop 1
  $('topoClientMeta').textContent = config.mac.enforceAllowedMacs
    ? `MAC guard: Enforced (${config.mac.profiles.filter(p => p.status === 'active').length} active)`
    : 'MAC guard: Open (all clients allowed)';

  // Topology Hop 2 (Forwarding server)
  const primaryUrl = forwarder.listenUrls[0]?.portalUrl || 'Forwarder stopped';
  $('topoForwarderUrl').textContent = primaryUrl;
  $('btnCopyTopoUrl').disabled = !forwarder.running;
  $('topoMacTag').textContent = config.mac.mode === 'passthrough'
    ? 'MAC: Pass-through'
    : config.mac.mode === 'fallback'
      ? `MAC: Fallback → ${config.mac.activeMac}`
      : `MAC: Override → ${config.mac.activeMac}`;
  $('topoMacTag').className = 'tag ' + (config.mac.mode === 'override' ? 'warn' : 'ok');
  $('topoForwarderMeta').textContent = forwarder.running
    ? `Bind ${forwarder.bindHost}:${forwarder.port} · URL rewrite ${config.forwarder.rewriteUrls ? 'ON' : 'OFF'}`
    : 'Click Start Forwarder to listen for clients';

  // Topology Hop 3 (Source server)
  const resolved = state.resolvedSource;
  $('topoSourceMode').textContent = effectiveSource.mode === 'mock'
    ? 'Built-in Mock'
    : (resolved?.redirected ? 'DynDNS → Redirect' : 'Custom Server');
  $('topoSourceMode').className = 'tag ' + (srcOnline ? 'ok' : 'danger');
  $('topoSourceUrl').textContent = effectiveSource.mode === 'custom' && resolved?.redirected
    ? `${effectiveSource.url} → ${resolved.origin}${config.source.apiPath}`
    : effectiveSource.origin + config.source.apiPath;
  $('topoSourceMeta').textContent = effectiveSource.mode === 'mock'
    ? `Mock MAC check ${config.mockSource.enforceMacRegistry ? 'ON' : 'OFF'} · Token ${config.mockSource.requireToken ? 'ON' : 'OFF'}`
    : (resolved?.redirected
      ? `Resolved to ${resolved.resolvedUrl} · Follow redirects ON`
      : `Follow redirects ${config.source.followRedirects ? 'ON' : 'OFF'} · Timeout ${config.source.timeoutMs} ms`);
}

function renderServerForms() {
  const { config, interfaces, forwarder, mock, resolvedSource } = state;

  // Bind host dropdown
  const select = $('fwdBindHost');
  select.replaceChildren();
  const seen = new Set();
  for (const nic of interfaces) {
    select.add(new Option(nic.label, nic.address));
    seen.add(nic.address);
  }
  if (!seen.has(config.forwarder.bindHost)) {
    select.add(new Option(`Custom (${config.forwarder.bindHost})`, config.forwarder.bindHost));
  }
  select.value = config.forwarder.bindHost;

  $('fwdPort').value = config.forwarder.port;
  $('fwdPublicUrl').value = config.forwarder.publicUrl || '';
  $('fwdTrustProxy').checked = Boolean(config.forwarder.trustProxy);
  $('fwdRewriteUrls').checked = Boolean(config.forwarder.rewriteUrls);
  $('fwdPreserveHost').checked = Boolean(config.forwarder.preserveHost);
  $('fwdLogBodies').checked = Boolean(config.forwarder.logBodies);
  $('fwdAllowedIps').value = (config.forwarder.allowedClientIps || []).join(', ');
  if ($('cfTargetAddr')) {
    $('cfTargetAddr').textContent = `127.0.0.1:${config.forwarder.port}`;
  }

  // Listen URLs list
  const listEl = $('fwdListenUrls');
  listEl.replaceChildren();
  if (!forwarder.running || !forwarder.listenUrls.length) {
    listEl.append(makeEl('span', 'Forwarder is stopped.', 'muted'));
  } else {
    for (const item of forwarder.listenUrls) {
      const row = makeEl('div', null, 'url-item');
      const left = makeEl('div', null, 'btn-row compact');
      if (item.isPublic) left.append(makeEl('span', 'Public', 'tag ok'));
      left.append(makeEl('code', item.portalUrl));
      row.append(left);
      const copyBtn = makeEl('button', 'Copy', 'btn ghost xs');
      copyBtn.type = 'button';
      copyBtn.onclick = () => copyText(item.portalUrl, 'Portal URL copied');
      row.append(copyBtn);
      listEl.append(row);
    }
  }

  // Source mode toggle
  $('srcUrl').value = config.source.url;
  $('srcFollowRedirects').checked = Boolean(config.source.followRedirects);
  $('srcRedirectTtl').value = config.source.redirectCacheSeconds ?? 300;
  setSourceModeUI(config.source.mode);
  $('srcPortalPath').value = config.source.portalPath;
  $('srcApiPath').value = config.source.apiPath;
  $('srcTimeout').value = config.source.timeoutMs;
  $('srcUserAgent').value = config.source.userAgent || '';
  $('srcRejectUnauthorized').checked = Boolean(config.source.rejectUnauthorized);
  $('srcExtraHeaders').value = Object.keys(config.source.extraHeaders || {}).length
    ? JSON.stringify(config.source.extraHeaders, null, 2)
    : '';

  const statusLine = $('resolvedRedirectStatus');
  if (!config.source.followRedirects) {
    statusLine.textContent = 'Redirect following is OFF (requests go directly to the configured URL).';
  } else if (resolvedSource && resolvedSource.entryUrl === config.source.url) {
    if (resolvedSource.error) {
      statusLine.textContent = `Last resolve error: ${resolvedSource.error}`;
    } else if (resolvedSource.redirected) {
      statusLine.textContent = `Resolved (${formatTime(resolvedSource.resolvedAt)}): ${resolvedSource.redirectChain.join(' → ')}`;
    } else {
      statusLine.textContent = `No redirect (${formatTime(resolvedSource.resolvedAt)}): ${resolvedSource.resolvedUrl}`;
    }
  } else {
    statusLine.textContent = 'Not resolved yet — click Resolve Now or Test Connection.';
  }

  // Mock source fields
  $('mockHost').value = config.mockSource.host;
  $('mockPort').value = config.mockSource.port;
  $('mockPortalName').value = config.mockSource.portalName;
  $('mockStbType').value = config.mockSource.stbType;
  $('mockEnforceMac').checked = Boolean(config.mockSource.enforceMacRegistry);
  $('mockRequireToken').checked = Boolean(config.mockSource.requireToken);
  $('mockStatusChip').textContent = mock.running ? `Running :${mock.port}` : 'Stopped';
  $('mockStatusChip').className = 'status-chip sm' + (mock.running ? ' running' : '');
  $('btnToggleMock').textContent = mock.running ? 'Stop Mock' : 'Start Mock';
  $('mockStatsLine').textContent =
    `API calls: ${mock.stats.apiCalls} · Authorized: ${mock.stats.authorized} · Denied: ${mock.stats.denied} · Stream hits: ${mock.stats.streamHits}` +
    (mock.stats.lastMac ? ` · Last MAC: ${mock.stats.lastMac}` : '');
}

function parseClientSourceUrl(input) {
  let trimmed = String(input || '').trim();
  if (!trimmed) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    trimmed = 'http://' + trimmed;
  }
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) return null;

  const rawPath = u.pathname.replace(/\/+$/, '');
  let detectedPortalPath = null;
  let detectedApiPath = null;
  if (rawPath === '/stalker_portal/c' || rawPath === '/stalker_portal') {
    detectedPortalPath = '/stalker_portal/c/';
    detectedApiPath = '/stalker_portal/server/load.php';
  } else if (rawPath === '/c') {
    detectedPortalPath = '/c/';
    detectedApiPath = '/portal.php';
  } else if (/\.php$/i.test(rawPath)) {
    detectedApiPath = rawPath;
    if (rawPath.startsWith('/stalker_portal/')) {
      detectedPortalPath = '/stalker_portal/c/';
    } else {
      const parent = rawPath.replace(/\/[^/]+$/, '').replace(/\/server$/i, '');
      detectedPortalPath = (parent || '') + '/c/';
    }
  } else if (/\/c$/i.test(rawPath)) {
    const prefix = rawPath.slice(0, -2);
    detectedPortalPath = prefix + '/c/';
    detectedApiPath = prefix + '/server/load.php';
  } else if (rawPath) {
    detectedPortalPath = rawPath + '/c/';
    detectedApiPath = rawPath + '/server/load.php';
  }
  return { origin: u.origin, detectedPortalPath, detectedApiPath };
}

function updateSourceUrlHint(applyDetectedPaths = false) {
  const hint = $('srcUrlHint');
  const raw = $('srcUrl').value.trim();
  if (!raw) {
    hint.textContent = 'Accepts full URLs with domain names, https:// or http://, optional port, and optional portal path (e.g. /c/ or /stalker_portal/c/).';
    return;
  }
  const parsed = parseClientSourceUrl(raw);
  if (!parsed) {
    hint.textContent = 'Enter a valid URL such as https://portal.example.com/c/ or http://tv.mydomain.com/stalker_portal/c/';
    return;
  }
  if (applyDetectedPaths && parsed.detectedPortalPath) {
    $('srcPortalPath').value = parsed.detectedPortalPath;
  }
  if (applyDetectedPaths && parsed.detectedApiPath) {
    $('srcApiPath').value = parsed.detectedApiPath;
  }
  hint.textContent = parsed.detectedApiPath
    ? `Origin: ${parsed.origin} · Detected Portal: ${parsed.detectedPortalPath} · API: ${parsed.detectedApiPath}`
    : `Origin: ${parsed.origin} · Uses Portal Entry Path and API Endpoint Path below.`;
}

function setSourceModeUI(mode) {
  all('[data-source-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.sourceMode === mode);
  });
  $('mockSourceFields').hidden = mode !== 'mock';
  $('customSourceFields').hidden = mode !== 'custom';
  if (mode === 'custom') updateSourceUrlHint(false);
}

function updateMacWirePreview() {
  const mode = document.querySelector('input[name="macMode"]:checked')?.value || 'passthrough';
  const rawMac = ($('macActive').value || '00:1A:79:00:00:01').trim();
  const uppercase = $('macUppercase').checked;
  const urlEncode = $('macUrlEncode').checked;
  const sendCookie = $('macSendCookie').checked;
  const sendQuery = $('macSendQuery').checked;
  const diag = $('macDiagHeader').checked;

  const formatted = uppercase ? rawMac.toUpperCase() : rawMac.toLowerCase();
  const cookieVal = urlEncode ? encodeURIComponent(formatted) : formatted;
  const apiPath = state?.config?.source?.apiPath || '/stalker_portal/server/load.php';
  const qs = sendQuery ? `?type=stb&action=handshake&mac=${encodeURIComponent(formatted)}` : '?type=stb&action=handshake';

  const lines = [
    `# Mode: ${mode.toUpperCase()}`,
    `GET ${apiPath}${qs} HTTP/1.1`,
  ];
  if (sendCookie) {
    lines.push(`Cookie: mac=${cookieVal}; stb_lang=en; timezone=UTC`);
  } else {
    lines.push(`# (mac cookie omitted)`);
  }
  if (diag) {
    lines.push(`X-KPTV-Forwarded-By: kptv-stalker-forwarder`);
    lines.push(`X-KPTV-Forwarded-MAC: ${formatted}`);
  }
  $('macWirePreview').textContent = lines.join('\n');
}

function renderMacTab() {
  const { config } = state;
  const radio = document.querySelector(`input[name="macMode"][value="${config.mac.mode}"]`);
  if (radio) radio.checked = true;

  $('macActive').value = config.mac.activeMac;
  $('macSendCookie').checked = Boolean(config.mac.sendInCookie);
  $('macUrlEncode').checked = Boolean(config.mac.urlEncodeCookie);
  $('macSendQuery').checked = Boolean(config.mac.sendInQuery);
  $('macUppercase').checked = Boolean(config.mac.uppercase);
  $('macDiagHeader').checked = Boolean(config.mac.addDiagnosticHeader);
  $('macEnforceGuard').checked = Boolean(config.mac.enforceAllowedMacs);
  updateMacWirePreview();

  // Profiles table
  const tbody = $('profilesBody');
  tbody.replaceChildren();
  if (!config.mac.profiles.length) {
    const tr = document.createElement('tr');
    const td = makeEl('td', 'No MAC profiles saved yet. Add one above to manage test devices.', 'muted');
    td.colSpan = 4;
    tr.append(td);
    tbody.append(tr);
    return;
  }

  for (const p of config.mac.profiles) {
    const isActive = p.mac === config.mac.activeMac;
    const tr = document.createElement('tr');
    if (isActive) tr.className = 'is-active';

    const tdLabel = document.createElement('td');
    tdLabel.append(makeEl('span', p.label, 'prof-name'));
    if (p.notes) tdLabel.append(makeEl('span', p.notes, 'prof-note'));

    const tdMac = makeEl('td', p.mac, 'mac-cell');

    const tdStatus = document.createElement('td');
    const sel = document.createElement('select');
    sel.className = 'status-select';
    sel.setAttribute('aria-label', `Status for ${p.label}`);
    for (const s of ['active', 'disabled', 'revoked']) {
      sel.add(new Option(s, s));
    }
    sel.value = p.status;
    sel.onchange = async () => {
      try {
        applyState(await api(`/mac/profiles/${encodeURIComponent(p.id)}`, {
          method: 'PUT',
          body: { status: sel.value },
        }));
        notify(`Updated ${p.label} → ${sel.value}`);
      } catch (err) {
        showBanner(err.message);
      }
    };
    tdStatus.append(sel);

    const tdActions = makeEl('td', null, 'right');
    const useBtn = makeEl('button', isActive ? 'Active' : 'Set Active', isActive ? 'btn primary xs' : 'btn secondary xs');
    useBtn.type = 'button';
    useBtn.disabled = isActive;
    useBtn.onclick = async () => {
      try {
        applyState(await api('/mac/active', { body: { mac: p.mac } }));
        notify(`Active MAC set to ${p.mac}`);
      } catch (err) {
        showBanner(err.message);
      }
    };

    const delBtn = makeEl('button', 'Remove', 'btn ghost xs');
    delBtn.type = 'button';
    delBtn.style.marginLeft = '6px';
    delBtn.onclick = async () => {
      try {
        applyState(await api(`/mac/profiles/${encodeURIComponent(p.id)}`, { method: 'DELETE' }));
        notify(`Removed ${p.label}`);
      } catch (err) {
        showBanner(err.message);
      }
    };

    tdActions.append(useBtn, delBtn);
    tr.append(tdLabel, tdMac, tdStatus, tdActions);
    tbody.append(tr);
  }
}

function renderScenarioOptions() {
  const { config } = state;
  const sel = $('scenMacPreset');
  const prev = sel.value;
  sel.replaceChildren();
  sel.add(new Option(`Active MAC (${config.mac.activeMac})`, config.mac.activeMac));
  sel.add(new Option('No MAC (simulate browser / curl)', '__none__'));
  for (const p of config.mac.profiles) {
    if (p.mac === config.mac.activeMac) continue;
    sel.add(new Option(`${p.label} — ${p.mac} [${p.status}]`, p.mac));
  }
  sel.add(new Option('Unregistered MAC (02:DE:AD:BE:EF:99)', '02:DE:AD:BE:EF:99'));
  sel.add(new Option('Custom MAC…', '__custom__'));
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  $('scenCustomMacWrap').hidden = sel.value !== '__custom__';
}

function renderTraffic() {
  const stats = state?.forwarder?.stats;
  if (stats) {
    $('statTotal').textContent = stats.totalRequests;
    $('statOk').textContent = stats.okResponses;
    $('statErr').textContent = stats.errorResponses;
    $('statBlocked').textContent = stats.blockedRequests;
    $('statBytes').textContent = formatBytes(stats.bytesForwarded);
    $('statUniqueMacs').textContent = (stats.uniqueIncomingMacs || []).length;
  }
  $('trafficBadge').textContent = logs.length;

  const q = ($('logSearch').value || '').trim().toLowerCase();
  const filter = $('logFilter').value;

  const filtered = logs.filter(entry => {
    if (filter === 'ok' && (entry.status < 200 || entry.status >= 400)) return false;
    if (filter === 'error' && entry.status < 400) return false;
    if (filter === 'blocked' && entry.status !== 403 && entry.macAction !== 'blocked' && entry.macAction !== 'ip_blocked') return false;
    if (!q) return true;
    const hay = [
      entry.incomingPath,
      entry.incomingMac,
      entry.forwardedMac,
      entry.clientIp,
      entry.status,
      entry.macAction,
      entry.error,
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });

  const container = $('trafficList');
  container.replaceChildren();
  if (!filtered.length) {
    container.append(makeEl('div', logs.length ? 'No requests match the current filter.' : 'No forwarded requests captured yet. Run a scenario or point a client at the forwarding server.', 'empty-state'));
    return;
  }

  for (const entry of filtered) {
    const details = document.createElement('details');
    details.className = 'log-item';
    details.open = openLogIds.has(entry.id);
    details.addEventListener('toggle', () => {
      if (details.open) openLogIds.add(entry.id);
      else openLogIds.delete(entry.id);
    });

    const summary = document.createElement('summary');
    summary.append(
      makeEl('span', formatTime(entry.timestamp), 'muted'),
      makeEl('strong', entry.method),
      makeEl('span', entry.incomingPath, 'log-path'),
      makeEl('span', `${entry.incomingMac || 'none'} → ${entry.forwardedMac || 'none'} (${entry.macAction})`, 'log-mac'),
      makeEl('span', entry.status || 'ERR', 'tag ' + statusClass(entry.status)),
      makeEl('span', `${entry.durationMs} ms`, 'muted log-dur')
    );

    const body = makeEl('div', null, 'log-detail');
    const meta = makeEl(
      'div',
      `Client IP: ${entry.clientIp} · Incoming MAC (${entry.incomingMacSource}): ${entry.incomingMac || 'none'} · Forwarded MAC: ${entry.forwardedMac || 'none'} · Action: ${entry.macAction} · Bytes: ${formatBytes(entry.bytesOut)}`
    );
    body.append(meta);

    if (entry.upstreamUrl) {
      const up = makeEl('div');
      up.append(makeEl('strong', 'Upstream URL: '), makeEl('code', entry.upstreamUrl));
      body.append(up);
    }
    if (entry.redirectChain && entry.redirectChain.length > 1) {
      const rc = makeEl('div');
      rc.append(makeEl('strong', 'Redirect Chain: '), makeEl('code', entry.redirectChain.join(' → ')));
      body.append(rc);
    }
    if (entry.error) {
      body.append(makeEl('div', `Error: ${entry.error}`, 'tag danger'));
    }

    const grid = makeEl('div', null, 'log-detail-grid');
    const left = makeEl('div');
    left.append(makeEl('strong', 'Incoming Request Headers'), makeEl('pre', JSON.stringify(entry.requestHeaders, null, 2)));
    const right = makeEl('div');
    right.append(makeEl('strong', 'Forwarded Upstream Headers'), makeEl('pre', JSON.stringify(entry.forwardedHeaders, null, 2)));
    grid.append(left, right);
    body.append(grid);

    if (entry.responsePreview) {
      const prevWrap = makeEl('div');
      let pretty = entry.responsePreview;
      try { pretty = JSON.stringify(JSON.parse(pretty), null, 2); } catch {}
      prevWrap.append(makeEl('strong', 'Response Body Preview'), makeEl('pre', pretty));
      body.append(prevWrap);
    }

    details.append(summary, body);
    container.append(details);
  }
}

function renderPresetsAndRaw() {
  const { config } = state;
  const list = $('presetList');
  list.replaceChildren();

  if (!config.presets.length) {
    list.append(makeEl('div', 'No presets saved yet. Configure your servers and MAC policy, then save a snapshot here.', 'empty-state'));
  } else {
    for (const preset of config.presets) {
      const row = makeEl('div', null, 'preset-row');
      const info = makeEl('div');
      const snap = preset.snapshot || {};
      const desc = `${snap.source?.mode === 'custom' ? snap.source.url : 'Built-in Mock'} · MAC: ${snap.mac?.mode || 'passthrough'} (${snap.mac?.activeMac || '—'})`;
      info.append(makeEl('strong', preset.name), makeEl('small', desc));

      const actions = makeEl('div', null, 'btn-row compact');
      const applyBtn = makeEl('button', 'Apply', 'btn primary xs');
      applyBtn.type = 'button';
      applyBtn.onclick = async () => {
        try {
          applyState(await api(`/presets/${encodeURIComponent(preset.id)}/apply`, { method: 'POST' }));
          notify(`Applied preset "${preset.name}"`);
        } catch (err) {
          showBanner(err.message);
        }
      };

      const delBtn = makeEl('button', 'Delete', 'btn ghost xs');
      delBtn.type = 'button';
      delBtn.onclick = async () => {
        try {
          applyState(await api(`/presets/${encodeURIComponent(preset.id)}`, { method: 'DELETE' }));
          notify(`Deleted preset "${preset.name}"`);
        } catch (err) {
          showBanner(err.message);
        }
      };

      actions.append(applyBtn, delBtn);
      row.append(info, actions);
      list.append(row);
    }
  }

  $('rawConfigJson').value = JSON.stringify(config, null, 2);
}

function applyState(nextState) {
  state = nextState;
  if (Array.isArray(nextState.recentLogs) && logs.length === 0) {
    logs = nextState.recentLogs.slice();
  }
  if (Array.isArray(nextState.startupWarnings) && nextState.startupWarnings.length) {
    showBanner(nextState.startupWarnings.join(' · '));
  }
  renderTopology();
  renderServerForms();
  renderMacTab();
  renderScenarioOptions();
  renderSimMacOptions();
  renderTraffic();
  renderPresetsAndRaw();
}

/* Form & Button Wiring */
all('[data-source-mode]').forEach(btn => {
  btn.addEventListener('click', () => setSourceModeUI(btn.dataset.sourceMode));
});

$('srcUrl').addEventListener('input', () => updateSourceUrlHint(false));
$('srcUrl').addEventListener('change', () => updateSourceUrlHint(true));
$('srcUrl').addEventListener('paste', () => setTimeout(() => updateSourceUrlHint(true), 0));

all('[data-path-preset]').forEach(btn => {
  btn.addEventListener('click', () => {
    const preset = PATH_PRESETS[btn.dataset.pathPreset];
    if (!preset) return;
    $('srcPortalPath').value = preset.portalPath;
    $('srcApiPath').value = preset.apiPath;
  });
});

all('[data-ua]').forEach(btn => {
  btn.addEventListener('click', () => {
    $('srcUserAgent').value = UA_PRESETS[btn.dataset.ua] ?? '';
  });
});

['macActive', 'macSendCookie', 'macUrlEncode', 'macSendQuery', 'macUppercase', 'macDiagHeader'].forEach(id => {
  $(id).addEventListener('input', updateMacWirePreview);
  $(id).addEventListener('change', updateMacWirePreview);
});
all('input[name="macMode"]').forEach(r => r.addEventListener('change', updateMacWirePreview));

$('btnCopyTopoUrl').onclick = () => {
  const url = state?.forwarder?.listenUrls?.[0]?.portalUrl;
  if (url) copyText(url, 'Forwarding portal URL copied');
};

if ($('btnCopyWinget')) {
  $('btnCopyWinget').onclick = () => copyText('winget install --id Cloudflare.cloudflared', 'Install command copied');
}

async function toggleForwarder() {
  try {
    const endpoint = state?.forwarder?.running ? '/forwarder/stop' : '/forwarder/start';
    applyState(await api(endpoint, { method: 'POST' }));
    notify(state.forwarder.running ? `Forwarder started on :${state.forwarder.port}` : 'Forwarder stopped');
  } catch (err) {
    showBanner(err.message);
  }
}

$('btnQuickToggleFwd').onclick = toggleForwarder;
$('btnToggleFwd').onclick = toggleForwarder;

$('btnRestartFwd').onclick = async () => {
  try {
    applyState(await api('/forwarder/restart', { method: 'POST' }));
    notify(`Forwarder restarted on :${state.forwarder.port}`);
  } catch (err) {
    showBanner(err.message);
  }
};

$('btnToggleMock').onclick = async () => {
  try {
    const endpoint = state?.mock?.running ? '/mock/stop' : '/mock/start';
    applyState(await api(endpoint, { method: 'POST' }));
    notify(state.mock.running ? `Mock Stalker started on :${state.mock.port}` : 'Mock Stalker stopped');
  } catch (err) {
    showBanner(err.message);
  }
};

$('formForwarder').onsubmit = async e => {
  e.preventDefault();
  try {
    const allowedIps = $('fwdAllowedIps').value
      .split(/[\s,]+/)
      .map(x => x.trim())
      .filter(Boolean);
    applyState(await api('/config', {
      method: 'PUT',
      body: {
        forwarder: {
          bindHost: $('fwdBindHost').value,
          port: Number($('fwdPort').value),
          publicUrl: $('fwdPublicUrl').value.trim(),
          trustProxy: $('fwdTrustProxy').checked,
          rewriteUrls: $('fwdRewriteUrls').checked,
          preserveHost: $('fwdPreserveHost').checked,
          logBodies: $('fwdLogBodies').checked,
          allowedClientIps: allowedIps,
        },
      },
    }));
    notify('Forwarding server settings applied');
  } catch (err) {
    showBanner(err.message);
  }
};

$('formSource').onsubmit = async e => {
  e.preventDefault();
  try {
    const mode = document.querySelector('[data-source-mode].active')?.dataset.sourceMode || 'mock';
    let extraHeaders = {};
    const rawHeaders = $('srcExtraHeaders').value.trim();
    if (rawHeaders) {
      extraHeaders = JSON.parse(rawHeaders);
    }
    applyState(await api('/config', {
      method: 'PUT',
      body: {
        source: {
          mode,
          url: $('srcUrl').value.trim(),
          portalPath: $('srcPortalPath').value.trim(),
          apiPath: $('srcApiPath').value.trim(),
          timeoutMs: Number($('srcTimeout').value),
          followRedirects: $('srcFollowRedirects').checked,
          redirectCacheSeconds: Number($('srcRedirectTtl').value),
          userAgent: $('srcUserAgent').value.trim(),
          rejectUnauthorized: $('srcRejectUnauthorized').checked,
          extraHeaders,
        },
        mockSource: {
          host: $('mockHost').value.trim(),
          port: Number($('mockPort').value),
          portalName: $('mockPortalName').value.trim(),
          stbType: $('mockStbType').value.trim(),
          enforceMacRegistry: $('mockEnforceMac').checked,
          requireToken: $('mockRequireToken').checked,
        },
      },
    }));
    notify('Source server settings saved');
  } catch (err) {
    showBanner(err.message);
  }
};

$('btnResolveSource').onclick = async () => {
  const btn = $('btnResolveSource');
  btn.disabled = true;
  try {
    // Save current URL and redirect settings first so Resolve Now tests what the user typed
    const urlVal = $('srcUrl').value.trim();
    if (!urlVal) throw new Error('Enter a Source Server URL first.');
    await api('/config', {
      method: 'PUT',
      body: {
        source: {
          mode: 'custom',
          url: urlVal,
          followRedirects: true,
          redirectCacheSeconds: Number($('srcRedirectTtl').value || 300),
        },
      },
    });
    const { resolved, state: nextState } = await api('/source/resolve', {
      method: 'POST',
      body: { applyPaths: true },
    });
    applyState(nextState);
    if (resolved?.error) {
      showBanner('Redirect resolution error: ' + resolved.error);
    } else if (resolved?.redirected) {
      notify(`Resolved redirect → ${resolved.origin}${resolved.detectedPortalPath || ''}`);
    } else {
      notify('URL reached directly (no redirect)');
    }
  } catch (err) {
    showBanner(err.message);
  } finally {
    btn.disabled = false;
  }
};

async function runProbe() {
  const box = $('probeResult');
  box.hidden = false;
  box.replaceChildren(makeEl('span', 'Testing direct connection to source server and via forwarder…', 'muted'));
  try {
    const res = await api('/test/connection', { method: 'POST' });
    box.replaceChildren();
    if (res.resolved?.redirected) {
      const chainRow = makeEl('div', null, 'probe-row');
      const left = makeEl('div');
      left.append(makeEl('strong', 'Redirect Chain: '), makeEl('code', res.resolved.redirectChain.join(' → ')));
      chainRow.append(left, makeEl('span', 'Resolved', 'tag ok'));
      box.append(chainRow);
    }
    const renderLine = (label, r) => {
      const row = makeEl('div', null, 'probe-row');
      const left = makeEl('div');
      left.append(makeEl('strong', label + ' '), makeEl('code', r.url));
      const right = makeEl('div', null, 'btn-row compact');
      right.append(
        makeEl('span', r.error ? `ERR: ${r.error}` : `HTTP ${r.status}`, 'tag ' + statusClass(r.status)),
        makeEl('span', `${r.durationMs} ms`, 'muted')
      );
      row.append(left, right);
      return row;
    };
    box.append(renderLine('Direct to Source:', res.direct));
    if (res.viaForwarder) {
      box.append(renderLine('Via Forwarder:', res.viaForwarder));
    } else {
      box.append(makeEl('span', 'Via Forwarder: skipped (forwarder is stopped)', 'muted'));
    }
    switchTab('servers');
    notify('Connection check finished');
  } catch (err) {
    box.replaceChildren(makeEl('span', err.message, 'tag danger'));
    showBanner(err.message);
  }
}

$('btnProbeSource').onclick = runProbe;
$('btnQuickProbe').onclick = runProbe;

$('btnGenMagMac').onclick = async () => {
  const { mac } = await api('/mac/generate', { body: { kind: 'mag' } });
  $('macActive').value = mac;
  updateMacWirePreview();
};

$('btnGenLocalMac').onclick = async () => {
  const { mac } = await api('/mac/generate', { body: { kind: 'local' } });
  $('macActive').value = mac;
  updateMacWirePreview();
};

$('btnProfRandom').onclick = async () => {
  const { mac } = await api('/mac/generate', { body: { kind: 'mag' } });
  $('profMac').value = mac;
};

$('formMacPolicy').onsubmit = async e => {
  e.preventDefault();
  try {
    const mode = document.querySelector('input[name="macMode"]:checked')?.value || 'passthrough';
    applyState(await api('/config', {
      method: 'PUT',
      body: {
        mac: {
          mode,
          activeMac: $('macActive').value.trim(),
          sendInCookie: $('macSendCookie').checked,
          urlEncodeCookie: $('macUrlEncode').checked,
          sendInQuery: $('macSendQuery').checked,
          uppercase: $('macUppercase').checked,
          addDiagnosticHeader: $('macDiagHeader').checked,
          enforceAllowedMacs: $('macEnforceGuard').checked,
        },
      },
    }));
    notify('MAC forwarding policy saved');
  } catch (err) {
    showBanner(err.message);
  }
};

$('formAddProfile').onsubmit = async e => {
  e.preventDefault();
  try {
    applyState(await api('/mac/profiles', {
      body: {
        label: $('profLabel').value.trim(),
        mac: $('profMac').value.trim(),
        status: $('profStatus').value,
        notes: $('profNotes').value.trim(),
        setActive: $('profSetActive').checked,
      },
    }));
    $('formAddProfile').reset();
    notify('MAC profile added');
  } catch (err) {
    showBanner(err.message);
  }
};

/* Scenario Tester */
$('scenType').onchange = () => {
  $('scenCustomPathWrap').hidden = $('scenType').value !== 'custom';
};

$('scenMacPreset').onchange = () => {
  $('scenCustomMacWrap').hidden = $('scenMacPreset').value !== '__custom__';
};

$('formScenario').onsubmit = async e => {
  e.preventDefault();
  const btn = $('btnRunScenario');
  btn.disabled = true;
  try {
    const presetVal = $('scenMacPreset').value;
    const clientMac = presetVal === '__none__'
      ? ''
      : presetVal === '__custom__'
        ? $('scenCustomMac').value.trim()
        : presetVal;
    const delivery = presetVal === '__none__' ? 'none' : $('scenDelivery').value;

    const result = await api('/test/scenario', {
      body: {
        scenario: $('scenType').value,
        clientMac,
        delivery,
        customPath: $('scenCustomPath').value.trim(),
      },
    });
    renderScenarioOutput(result);
    notify(`Scenario finished: ${result.passed}/${result.total} succeeded`);
  } catch (err) {
    showBanner(err.message);
  } finally {
    btn.disabled = false;
  }
};

/* Shared Video Stream Player Controller (used by both Scenario Tester and MAG Simulator) */
function createVideoPlayer(videoEl, overlayEl, { onResolution } = {}) {
  let hlsInstance = null;

  function setOverlay(title, detail, codeText = '') {
    if (!overlayEl) return;
    if (!title) {
      overlayEl.hidden = true;
      overlayEl.replaceChildren();
      return;
    }
    overlayEl.hidden = false;
    overlayEl.replaceChildren(makeEl('strong', title));
    if (detail) overlayEl.append(makeEl('p', detail, 'muted'));
    if (codeText) overlayEl.append(makeEl('code', codeText));
  }

  function stop(standbyTitle = '', standbyDetail = '') {
    if (hlsInstance) {
      hlsInstance.destroy();
      hlsInstance = null;
    }
    videoEl.pause();
    videoEl.removeAttribute('src');
    videoEl.load();
    setOverlay(standbyTitle, standbyDetail);
  }

  videoEl.addEventListener('resize', () => {
    if (onResolution) {
      onResolution(videoEl.videoHeight ? `${videoEl.videoWidth}×${videoEl.videoHeight}` : '');
    }
  });

  async function playTuned(tuneResult) {
    stop('Probing stream…', tuneResult.streamUrl);
    const probe = await api(`/sim/probe/${encodeURIComponent(tuneResult.streamId)}`);
    if (!probe.ok) {
      setOverlay(
        `Stream unavailable (${probe.status ? 'HTTP ' + probe.status : 'Connection error'})`,
        probe.error || 'The upstream stream did not return a playable response.',
        tuneResult.streamUrl
      );
      return probe;
    }

    if (probe.format === 'hls') {
      if (window.Hls && window.Hls.isSupported()) {
        setOverlay('');
        hlsInstance = new window.Hls({ enableWorker: true, maxBufferLength: 20 });
        hlsInstance.on(window.Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal) {
            setOverlay(
              'HLS playback error',
              `Could not decode HLS stream (${data.details || data.type}). You can still copy the stream URL to test in VLC.`,
              tuneResult.streamUrl
            );
          }
        });
        hlsInstance.loadSource(tuneResult.playUrl);
        hlsInstance.attachMedia(videoEl);
        videoEl.play().catch(() => {});
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        setOverlay('');
        videoEl.src = tuneResult.playUrl;
        videoEl.play().catch(() => {});
      } else {
        setOverlay(
          'HLS stream verified (HTTP 200) — hls.js not installed',
          'Run "npm --prefix browser-prototype ci --ignore-scripts" (or launch via Start Manager.cmd) and reload to play HLS in Chrome/Edge.',
          tuneResult.streamUrl
        );
      }
      return probe;
    }

    if (probe.format === 'mpegts') {
      if (probe.remuxUrl) {
        setOverlay('');
        videoEl.src = probe.remuxUrl;
        videoEl.play().catch(() => {});
      } else {
        setOverlay(
          `Live MPEG-TS stream verified (HTTP ${probe.status} · ${formatBytes(probe.bytesSampled)} sampled)`,
          'Browsers cannot play raw .ts streams natively without ffmpeg on PATH. Install ffmpeg to auto-remux in-browser, or click Copy Stream URL and open it in VLC.',
          tuneResult.streamUrl
        );
      }
      return probe;
    }

    // Native MP4 / WebM / Audio fallback
    setOverlay('');
    videoEl.src = tuneResult.playUrl;
    videoEl.play().catch(() => {});
    return probe;
  }

  return { playTuned, stop, setOverlay };
}

function findPlayableCmd(step) {
  const js = step?.json?.js;
  if (!js) return null;
  if (typeof js.cmd === 'string' && /https?:\/\//i.test(js.cmd)) {
    return { cmd: js.cmd, skipCreateLink: true, label: step.name };
  }
  if (Array.isArray(js.data)) {
    const first = js.data.find(item => typeof item?.cmd === 'string' && /https?:\/\//i.test(item.cmd));
    if (first) {
      return { cmd: first.cmd, skipCreateLink: false, label: first.name || 'First channel' };
    }
  }
  return null;
}

const scenPlayer = createVideoPlayer($('scenVideo'), $('scenVideoStatus'));
let lastScenStream = null;
let lastScenRun = null;

async function watchScenarioCmd(playable, runContext) {
  $('scenPlayerWrap').hidden = false;
  $('scenPlayerTitle').textContent = `Watching: ${playable.label}`;
  $('scenPlayerMeta').textContent = 'Tuning through forwarder…';
  try {
    const tuned = await api('/sim/tune', {
      body: {
        cmd: playable.cmd,
        mac: runContext.clientMac || state?.config?.mac?.activeMac || '',
        delivery: runContext.delivery === 'none' ? 'cookie' : (runContext.delivery || 'cookie'),
        skipCreateLink: playable.skipCreateLink,
      },
    });
    lastScenStream = { tuned, runContext };
    const probe = await scenPlayer.playTuned(tuned);
    $('scenPlayerMeta').textContent = `${(probe.format || 'stream').toUpperCase()} · HTTP ${probe.status || 'ERR'} · ${probe.durationMs} ms · ${tuned.streamUrl}`;
    $('scenPlayerWrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    scenPlayer.setOverlay('Could not tune stream', err.message, playable.cmd);
    showBanner(err.message);
  }
}

$('btnScenCopyUrl').onclick = () => {
  if (lastScenStream?.tuned?.streamUrl) copyText(lastScenStream.tuned.streamUrl, 'Stream URL copied');
};

$('btnScenClosePlayer').onclick = () => {
  scenPlayer.stop();
  $('scenPlayerWrap').hidden = true;
};

$('btnScenOpenSim').onclick = async () => {
  const ctx = lastScenStream?.runContext || lastScenRun;
  scenPlayer.stop();
  $('scenPlayerWrap').hidden = true;
  switchTab('simulator');
  if (ctx?.clientMac) {
    const sel = $('simMacPreset');
    if ([...sel.options].some(o => o.value === ctx.clientMac)) {
      sel.value = ctx.clientMac;
      $('simCustomMacWrap').hidden = true;
    } else {
      sel.value = '__custom__';
      $('simCustomMacWrap').hidden = false;
      $('simCustomMac').value = ctx.clientMac;
    }
  }
  await bootSimulator();
};

function renderScenarioOutput(result) {
  lastScenRun = result;
  const out = $('scenarioOutput');
  out.hidden = false;
  out.replaceChildren();

  const summary = makeEl('div', null, 'scenario-summary');
  const left = makeEl('div');
  left.append(
    makeEl('strong', `${result.passed} / ${result.total} steps succeeded`),
    makeEl('div', `MAC Mode: ${result.macMode} · Active MAC: ${result.activeMac} · Simulated Client MAC: ${result.clientMac || 'none'} (${result.delivery})`, 'muted')
  );
  summary.append(left, makeEl('span', formatTime(result.ranAt), 'muted'));
  out.append(summary);

  for (const step of result.steps) {
    const playable = step.ok ? findPlayableCmd(step) : null;
    const details = document.createElement('details');
    details.className = 'step-card';
    details.open = result.steps.length === 1 || !step.ok || Boolean(playable);

    const sum = document.createElement('summary');
    const title = makeEl('div');
    title.append(makeEl('strong', step.name + ' '), makeEl('code', step.path, 'muted'));
    const right = makeEl('div', null, 'btn-row compact');
    if (playable) right.append(makeEl('span', 'Stream Ready', 'tag ok'));
    if (step.usedToken) right.append(makeEl('span', 'Bearer Token', 'tag ok'));
    right.append(
      makeEl('span', step.error ? 'ERR' : `HTTP ${step.status}`, 'tag ' + statusClass(step.status)),
      makeEl('span', `${step.durationMs} ms`, 'muted')
    );
    sum.append(title, right);

    const body = makeEl('div', null, 'step-body');
    body.append(makeEl('div', `URL: ${step.url}`, 'muted'));
    if (step.error) body.append(makeEl('div', `Error: ${step.error}`, 'tag danger'));

    if (playable) {
      const watchBar = makeEl('div', null, 'step-watch-bar');
      watchBar.append(makeEl('code', playable.cmd));
      const btns = makeEl('div', null, 'btn-row compact');
      const watchBtn = makeEl('button', '▶ Watch Stream Here', 'btn primary xs');
      watchBtn.type = 'button';
      watchBtn.onclick = () => watchScenarioCmd(playable, result);
      const copyBtn = makeEl('button', 'Copy URL', 'btn secondary xs');
      copyBtn.type = 'button';
      copyBtn.onclick = () => copyText(playable.cmd.replace(/^(?:ffmpeg|ffrt\d*|auto|solution)\s+/i, '').trim(), 'Stream URL copied');
      btns.append(watchBtn, copyBtn);
      watchBar.append(btns);
      body.append(watchBar);
    }

    const formatted = step.json ? JSON.stringify(step.json, null, 2) : (step.body || '(empty response)');
    body.append(makeEl('pre', formatted));

    details.append(sum, body);
    out.append(details);
  }
}

/* Dedicated MAG Simulator Tab */
let simSession = null;
let simFilteredChannels = [];
let simActiveChannel = null;
let simLastTuned = null;
let simVisibleLimit = 250;

const simPlayer = createVideoPlayer($('simVideo'), $('simOverlay'), {
  onResolution: res => { $('simOsdRes').textContent = res; },
});

function renderSimMacOptions() {
  if (!state) return;
  const { config } = state;
  const sel = $('simMacPreset');
  const prev = sel.value;
  sel.replaceChildren();
  sel.add(new Option(`Active MAC (${config.mac.activeMac})`, config.mac.activeMac));
  for (const p of config.mac.profiles) {
    if (p.mac === config.mac.activeMac) continue;
    sel.add(new Option(`${p.label} — ${p.mac} [${p.status}]`, p.mac));
  }
  sel.add(new Option('Custom MAC…', '__custom__'));
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  $('simCustomMacWrap').hidden = sel.value !== '__custom__';
}

$('simMacPreset').onchange = () => {
  $('simCustomMacWrap').hidden = $('simMacPreset').value !== '__custom__';
};

function renderSimBootStrip() {
  const strip = $('simBootStrip');
  if (!simSession) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  strip.replaceChildren();

  const chips = makeEl('div', null, 'sim-boot-chips');
  for (const b of simSession.bootLog) {
    const label = b.step === 'channels'
      ? `Channels ${b.status || 'ERR'} (${b.count ?? 0})`
      : `${b.step} ${b.status || 'ERR'}`;
    chips.append(makeEl('span', `${label} · ${b.durationMs}ms`, 'tag ' + (b.ok ? 'ok' : 'danger')));
  }
  strip.append(chips);

  const prof = simSession.profile;
  const metaText = prof
    ? `Subscriber: ${prof.name || prof.login || 'Active'} · Plan: ${prof.tariff_plan || '—'}${prof.expire_billing_date ? ' · Exp: ' + prof.expire_billing_date.slice(0, 10) : ''}`
    : `MAC: ${simSession.mac || 'default'} · Model: ${simSession.stbModel}`;
  strip.append(makeEl('span', metaText, 'muted'));
}

function renderSimChannelList() {
  const listEl = $('simChannelList');
  listEl.replaceChildren();
  if (!simSession) {
    $('simChannelCount').textContent = '0';
    listEl.append(makeEl('div', 'Boot the simulator to load channels from your Stalker portal.', 'empty-state'));
    return;
  }

  const genre = $('simGenre').value;
  const q = ($('simSearch').value || '').trim().toLowerCase();
  simFilteredChannels = simSession.channels.filter(ch => {
    if (genre && genre !== '*' && ch.genreId !== genre) return false;
    if (!q) return true;
    return `${ch.number} ${ch.name} ${ch.genreName}`.toLowerCase().includes(q);
  });

  $('simChannelCount').textContent = simFilteredChannels.length;
  if (!simFilteredChannels.length) {
    listEl.append(makeEl('div', simSession.channels.length ? 'No channels match your search/genre.' : 'Portal returned 0 channels for this MAC.', 'empty-state'));
    return;
  }

  const frag = document.createDocumentFragment();
  const visible = simFilteredChannels.slice(0, simVisibleLimit);
  for (const ch of visible) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sim-ch-btn' + (simActiveChannel?.id === ch.id ? ' active' : '');
    btn.append(makeEl('span', String(ch.number).padStart(2, '0'), 'sim-ch-num'));
    if (ch.logoUrl) {
      const img = document.createElement('img');
      img.className = 'sim-ch-logo';
      img.src = ch.logoUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.onerror = () => { img.hidden = true; };
      btn.append(img);
    }
    btn.append(makeEl('span', ch.name, 'sim-ch-name'));
    if (ch.hd) btn.append(makeEl('span', 'HD', 'tag'));
    btn.onclick = () => tuneSimChannel(ch);
    frag.append(btn);
  }

  if (simFilteredChannels.length > simVisibleLimit) {
    const more = makeEl('button', `Show more (${simFilteredChannels.length - simVisibleLimit} remaining)`, 'btn secondary sm');
    more.type = 'button';
    more.onclick = () => {
      simVisibleLimit += 250;
      renderSimChannelList();
    };
    frag.append(more);
  }
  listEl.append(frag);
}

async function tuneSimChannel(channel) {
  if (!simSession || !channel) return;
  simActiveChannel = channel;
  renderSimChannelList();

  $('simOsd').hidden = false;
  $('simOsdNum').textContent = String(channel.number).padStart(2, '0');
  $('simOsdName').textContent = channel.name;
  $('simOsdFmt').textContent = 'TUNING';
  $('simOsdRes').textContent = '';
  $('simStreamMeta').textContent = `Requesting create_link for ${channel.name}…`;
  $('btnSimStop').disabled = false;
  $('btnSimRetry').disabled = false;
  $('btnSimPrev').disabled = simFilteredChannels.length <= 1;
  $('btnSimNext').disabled = simFilteredChannels.length <= 1;

  try {
    const tuned = await api('/sim/tune', {
      body: {
        sessionId: simSession.sessionId,
        channelId: channel.id,
        cmd: channel.cmd,
      },
    });
    simLastTuned = tuned;
    $('btnSimCopyUrl').disabled = false;
    const probe = await simPlayer.playTuned(tuned);
    $('simOsdFmt').textContent = (probe.format || 'stream').toUpperCase();
    $('simOsdFmt').className = 'tag ' + (probe.ok ? 'ok' : 'danger');
    $('simStreamMeta').textContent = `${probe.ok ? 'OK' : 'ERR'} HTTP ${probe.status || '0'} · ${probe.durationMs}ms · ${tuned.streamUrl}`;
  } catch (err) {
    $('simOsdFmt').textContent = 'ERR';
    $('simOsdFmt').className = 'tag danger';
    $('simStreamMeta').textContent = err.message;
    simPlayer.setOverlay('Failed to tune channel', err.message, channel.cmd);
    showBanner(err.message);
  }
}

function zapSimChannel(delta) {
  if (!simFilteredChannels.length) return;
  const idx = simFilteredChannels.findIndex(c => c.id === simActiveChannel?.id);
  const nextIdx = idx < 0 ? 0 : (idx + delta + simFilteredChannels.length) % simFilteredChannels.length;
  tuneSimChannel(simFilteredChannels[nextIdx]);
}

async function bootSimulator() {
  const btn = $('btnSimConnect');
  btn.disabled = true;
  simPlayer.stop('Booting MAG Simulator…', 'Running handshake, get_profile, get_genres, and get_all_channels through your forwarding server.');
  try {
    const presetVal = $('simMacPreset').value;
    const mac = presetVal === '__custom__' ? $('simCustomMac').value.trim() : presetVal;
    const result = await api('/sim/connect', {
      body: {
        mac,
        stbModel: $('simStbModel').value,
        delivery: $('simDelivery').value,
      },
    });
    simSession = result;
    simActiveChannel = null;
    simLastTuned = null;
    simVisibleLimit = 250;

    $('simStatusChip').textContent = result.connected
      ? `Connected · ${result.channels.length} ch`
      : 'Auth / Boot Failed';
    $('simStatusChip').className = 'status-chip' + (result.connected ? ' running' : '');

    const genreSel = $('simGenre');
    genreSel.replaceChildren(new Option('All genres', '*'));
    for (const g of result.genres) {
      if (g.id === '*') continue;
      genreSel.add(new Option(g.title, g.id));
    }
    $('simSearch').value = '';
    renderSimBootStrip();
    renderSimChannelList();

    if (result.channels.length > 0) {
      notify(`MAG booted: loaded ${result.channels.length} channels`);
      await tuneSimChannel(result.channels[0]);
    } else {
      simPlayer.setOverlay(
        result.connected ? 'Connected — 0 channels returned' : 'Portal rejected MAG boot',
        'Check the boot step badges above or open Live Traffic to inspect the exact portal response.'
      );
    }
  } catch (err) {
    $('simStatusChip').textContent = 'Boot Error';
    $('simStatusChip').className = 'status-chip';
    simPlayer.setOverlay('MAG boot failed', err.message);
    showBanner(err.message);
  } finally {
    btn.disabled = false;
  }
}

$('formSimBoot').onsubmit = e => {
  e.preventDefault();
  bootSimulator();
};

$('simGenre').onchange = () => { simVisibleLimit = 250; renderSimChannelList(); };
$('simSearch').oninput = () => { simVisibleLimit = 250; renderSimChannelList(); };
$('btnSimPrev').onclick = () => zapSimChannel(-1);
$('btnSimNext').onclick = () => zapSimChannel(1);
$('btnSimRetry').onclick = () => { if (simActiveChannel) tuneSimChannel(simActiveChannel); };
$('btnSimCopyUrl').onclick = () => {
  if (simLastTuned?.streamUrl) copyText(simLastTuned.streamUrl, 'Stream URL copied');
};
$('btnSimStop').onclick = () => {
  simPlayer.stop('Playback Stopped', 'Select any channel on the right to tune again.');
  $('simOsd').hidden = true;
  $('simStreamMeta').textContent = 'Stopped';
  $('btnSimStop').disabled = true;
};

document.addEventListener('keydown', evt => {
  if ($('view-simulator').hidden || !simSession) return;
  if (evt.target.closest('input,select,textarea,button')) return;
  if (evt.key === 'ArrowUp' || evt.key === 'PageUp') { evt.preventDefault(); zapSimChannel(-1); }
  else if (evt.key === 'ArrowDown' || evt.key === 'PageDown') { evt.preventDefault(); zapSimChannel(1); }
});

/* Traffic Controls */
$('logSearch').oninput = renderTraffic;
$('logFilter').onchange = renderTraffic;

$('btnClearLogs').onclick = async () => {
  await api('/logs', { method: 'DELETE' });
  logs = [];
  renderTraffic();
  notify('Traffic log cleared');
};

$('btnResetStats').onclick = async () => {
  applyState(await api('/stats/reset', { method: 'POST' }));
  notify('Counters reset');
};

/* Presets & Raw JSON */
$('formSavePreset').onsubmit = async e => {
  e.preventDefault();
  try {
    const name = $('presetName').value.trim();
    applyState(await api('/presets', { body: { name } }));
    $('presetName').value = '';
    notify(`Saved preset "${name}"`);
  } catch (err) {
    showBanner(err.message);
  }
};

$('btnApplyRawConfig').onclick = async () => {
  try {
    const parsed = JSON.parse($('rawConfigJson').value);
    applyState(await api('/config', { method: 'PUT', body: parsed }));
    notify('Raw JSON configuration applied');
  } catch (err) {
    showBanner('Invalid JSON config: ' + err.message);
  }
};

$('btnCopyConfig').onclick = () => copyText($('rawConfigJson').value, 'Config JSON copied');

$('btnResetDefaults').onclick = async () => {
  try {
    applyState(await api('/config/reset', { method: 'POST' }));
    notify('Configuration reset to defaults');
  } catch (err) {
    showBanner(err.message);
  }
};

/* SSE Live Stream */
function connectEvents() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource('/api/events');
  eventSource.addEventListener('state', evt => {
    try {
      applyState(JSON.parse(evt.data));
    } catch {}
  });
  eventSource.addEventListener('log', evt => {
    try {
      const entry = JSON.parse(evt.data);
      logs.unshift(entry);
      if (logs.length > 120) logs.length = 120;
      api('/state').then(next => {
        state = next;
        renderTopology();
        renderTraffic();
        $('mockStatsLine').textContent =
          `API calls: ${state.mock.stats.apiCalls} · Authorized: ${state.mock.stats.authorized} · Denied: ${state.mock.stats.denied} · Stream hits: ${state.mock.stats.streamHits}` +
          (state.mock.stats.lastMac ? ` · Last MAC: ${state.mock.stats.lastMac}` : '');
      }).catch(() => renderTraffic());
    } catch {}
  });
  eventSource.addEventListener('logs_cleared', () => {
    logs = [];
    renderTraffic();
  });
}

/* Boot */
api('/state')
  .then(data => {
    logs = Array.isArray(data.recentLogs) ? data.recentLogs.slice() : [];
    applyState(data);
    connectEvents();
  })
  .catch(err => showBanner('Could not load KPTV Manager state: ' + err.message));
