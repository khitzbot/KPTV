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
  renderTopology();
  renderServerForms();
  renderMacTab();
  renderScenarioOptions();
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

function renderScenarioOutput(result) {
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
    const details = document.createElement('details');
    details.className = 'step-card';
    details.open = result.steps.length === 1 || !step.ok;

    const sum = document.createElement('summary');
    const title = makeEl('div');
    title.append(makeEl('strong', step.name + ' '), makeEl('code', step.path, 'muted'));
    const right = makeEl('div', null, 'btn-row compact');
    if (step.usedToken) right.append(makeEl('span', 'Bearer Token', 'tag ok'));
    right.append(
      makeEl('span', step.error ? 'ERR' : `HTTP ${step.status}`, 'tag ' + statusClass(step.status)),
      makeEl('span', `${step.durationMs} ms`, 'muted')
    );
    sum.append(title, right);

    const body = makeEl('div', null, 'step-body');
    body.append(makeEl('div', `URL: ${step.url}`, 'muted'));
    if (step.error) body.append(makeEl('div', `Error: ${step.error}`, 'tag danger'));
    const formatted = step.json ? JSON.stringify(step.json, null, 2) : (step.body || '(empty response)');
    body.append(makeEl('pre', formatted));

    details.append(sum, body);
    out.append(details);
  }
}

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
