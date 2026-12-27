import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CONFIG_PATH = fileURLToPath(new URL('./manager-config.json', import.meta.url));

export const MAC_MODES = ['passthrough', 'fallback', 'override'];
export const SOURCE_MODES = ['mock', 'custom'];
export const PROFILE_STATUSES = ['active', 'disabled', 'revoked'];

export function normalizeMac(value, { uppercase = true } = {}) {
  if (typeof value !== 'string') return null;
  let decoded = value.trim();
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    return null;
  }
  const clean = decoded.replace(/[-:.]/g, '');
  if (!/^[0-9a-fA-F]{12}$/.test(clean)) return null;
  const formatted = clean.match(/.{2}/g).join(':');
  return uppercase ? formatted.toUpperCase() : formatted.toLowerCase();
}

export function formatMacValue(mac, { uppercase = true, urlEncode = false } = {}) {
  const normalized = normalizeMac(mac, { uppercase });
  if (!normalized) return '';
  return urlEncode ? encodeURIComponent(normalized) : normalized;
}

export function randomTestMac(prefix = '00:1A:79') {
  const prefixBytes = prefix
    .split(':')
    .map(part => part.trim())
    .filter(Boolean);
  const needed = Math.max(0, 6 - prefixBytes.length);
  const bytes = randomBytes(needed);
  const rest = Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase());
  return [...prefixBytes.map(b => b.toUpperCase()), ...rest].slice(0, 6).join(':');
}

export function parseCookieHeader(header) {
  const entries = [];
  if (typeof header !== 'string' || !header.trim()) return entries;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) entries.push([name, value]);
  }
  return entries;
}

export function extractMacFromRequest(headers = {}, searchParams = null) {
  const cookies = parseCookieHeader(headers.cookie || headers.Cookie || '');
  const cookieEntry = cookies.find(([name]) => name.toLowerCase() === 'mac');
  if (cookieEntry && cookieEntry[1]) {
    const normalized = normalizeMac(cookieEntry[1]);
    return {
      raw: cookieEntry[1],
      mac: normalized,
      valid: Boolean(normalized),
      source: 'cookie',
    };
  }
  const queryMac = searchParams?.get('mac');
  if (queryMac) {
    const normalized = normalizeMac(queryMac);
    return {
      raw: queryMac,
      mac: normalized,
      valid: Boolean(normalized),
      source: 'query',
    };
  }
  const headerMac = headers['x-client-mac'] || headers['x-mac-address'] || headers['x-stb-mac'];
  if (typeof headerMac === 'string' && headerMac.trim()) {
    const normalized = normalizeMac(headerMac);
    return {
      raw: headerMac.trim(),
      mac: normalized,
      valid: Boolean(normalized),
      source: 'header',
    };
  }
  return { raw: '', mac: null, valid: false, source: 'none' };
}

export function setCookieMac(cookieHeader, mac, { urlEncode = true, uppercase = true } = {}) {
  const entries = parseCookieHeader(cookieHeader).filter(([name]) => name.toLowerCase() !== 'mac');
  if (mac) {
    const value = formatMacValue(mac, { urlEncode, uppercase });
    if (value) entries.unshift(['mac', value]);
  }
  return entries.map(([k, v]) => `${k}=${v}`).join('; ');
}

export function removeCookieMac(cookieHeader) {
  return parseCookieHeader(cookieHeader)
    .filter(([name]) => name.toLowerCase() !== 'mac')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export function listNetworkInterfaces() {
  const result = [
    { id: '127.0.0.1', label: 'Loopback (127.0.0.1 · This PC only)', address: '127.0.0.1', internal: true },
    { id: '0.0.0.0', label: 'All Interfaces (0.0.0.0 · LAN accessible)', address: '0.0.0.0', internal: false },
  ];
  const seen = new Set(['127.0.0.1', '0.0.0.0']);
  const interfaces = networkInterfaces();
  for (const [name, list] of Object.entries(interfaces)) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal || seen.has(info.address)) continue;
      seen.add(info.address);
      result.push({
        id: info.address,
        label: `${name} (${info.address})`,
        address: info.address,
        netmask: info.netmask,
        internal: false,
      });
    }
  }
  return result;
}

export function createDefaultConfig() {
  return {
    source: {
      mode: 'mock',
      url: 'http://127.0.0.1:8797',
      portalPath: '/stalker_portal/c/',
      apiPath: '/stalker_portal/server/load.php',
      timeoutMs: 10000,
      followRedirects: true,
      redirectCacheSeconds: 300,
      rejectUnauthorized: true,
      userAgent: 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3',
      extraHeaders: {},
    },
    mockSource: {
      enabled: true,
      host: '127.0.0.1',
      port: 8797,
      enforceMacRegistry: true,
      requireToken: false,
      stbType: 'MAG254',
      portalName: 'KPTV Stalker Mock',
    },
    forwarder: {
      enabled: true,
      bindHost: '127.0.0.1',
      port: 8796,
      publicUrl: '',
      trustProxy: true,
      rewriteUrls: true,
      preserveHost: false,
      allowedClientIps: [],
      logBodies: true,
    },
    mac: {
      mode: 'passthrough',
      activeMac: '00:1A:79:00:00:01',
      sendInCookie: true,
      sendInQuery: false,
      urlEncodeCookie: true,
      uppercase: true,
      addDiagnosticHeader: true,
      enforceAllowedMacs: false,
      profiles: [
        {
          id: 'mag-primary',
          label: 'Primary Test MAG254',
          mac: '00:1A:79:00:00:01',
          status: 'active',
          notes: 'Registered active device for baseline Stalker checks',
        },
        {
          id: 'mag-secondary',
          label: 'Secondary Test Box',
          mac: '00:1A:79:00:00:02',
          status: 'active',
          notes: 'Second device for multi-client testing',
        },
        {
          id: 'mag-blocked',
          label: 'Revoked Test Device',
          mac: '02:AA:BB:CC:DD:03',
          status: 'revoked',
          notes: 'Negative test case (expected 403 denied)',
        },
      ],
    },
    presets: [],
  };
}

function validPort(value, fallback, allowZero = false) {
  const num = Number(value);
  if (!Number.isInteger(num)) return fallback;
  if (allowZero && num === 0) return 0;
  if (num < 1 || num > 65535) throw new RangeError('Port must be an integer between 1 and 65535.');
  return num;
}

function validPath(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith('/')) return '/' + trimmed;
  return trimmed;
}

export function parseSourceUrl(input) {
  if (typeof input !== 'string') return null;
  let trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    trimmed = 'http://' + trimmed;
  }
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname) {
    return null;
  }

  const rawPath = u.pathname.replace(/\/+$/, '');
  let basePath = '';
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
      const parent = rawPath.replace(/\/[^/]+$/, '');
      const cleanParent = parent.replace(/\/server$/i, '');
      basePath = cleanParent;
      detectedPortalPath = (cleanParent || '') + '/c/';
    }
  } else if (/\/c$/i.test(rawPath)) {
    const prefix = rawPath.slice(0, -2);
    basePath = prefix;
    detectedPortalPath = prefix + '/c/';
    detectedApiPath = prefix + '/server/load.php';
  } else if (rawPath) {
    basePath = rawPath;
    detectedPortalPath = rawPath + '/c/';
    detectedApiPath = rawPath + '/server/load.php';
  }

  const normalizedUrl = rawPath ? `${u.origin}${u.pathname}` : u.origin;
  return {
    url: normalizedUrl,
    origin: u.origin,
    basePath,
    detectedPortalPath,
    detectedApiPath,
  };
}

function validOriginUrl(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = parseSourceUrl(value);
  if (!parsed) {
    throw new TypeError('Source server URL must be a valid domain or IP URL (e.g. https://portal.example.com/c/ or http://192.168.1.50:88).');
  }
  return parsed.url;
}

function validBindHost(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const trimmed = value.trim();
  if (trimmed === '0.0.0.0' || trimmed === '127.0.0.1' || isIPv4(trimmed)) return trimmed;
  throw new TypeError('Bind host must be a valid IPv4 address (e.g. 127.0.0.1, 0.0.0.0, or a LAN IP).');
}

function sanitizeHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [key, val] of Object.entries(input)) {
    const k = String(key).trim();
    if (!k || !/^[A-Za-z0-9-]+$/.test(k)) continue;
    const v = String(val ?? '').replace(/[\r\n]/g, '').trim();
    if (v) out[k] = v;
  }
  return out;
}

function sanitizeProfiles(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const seenMacs = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const mac = normalizeMac(item.mac);
    if (!mac || seenMacs.has(mac)) continue;
    seenMacs.add(mac);
    const status = PROFILE_STATUSES.includes(item.status) ? item.status : 'active';
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : randomUUID().slice(0, 12);
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 80) : mac;
    const notes = typeof item.notes === 'string' ? item.notes.trim().slice(0, 200) : '';
    out.push({ id, label, mac, status, notes });
  }
  return out;
}

function sanitizeIpList(input) {
  if (typeof input === 'string') {
    input = input.split(/[\s,]+/).filter(Boolean);
  }
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    const ip = String(raw).trim();
    if (!ip || seen.has(ip)) continue;
    if (!isIPv4(ip)) throw new TypeError(`Invalid client IPv4 address: ${ip}`);
    seen.add(ip);
    out.push(ip);
  }
  return out;
}

function sanitizePresets(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list.slice(0, 25)) {
    if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) continue;
    out.push({
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : randomUUID().slice(0, 12),
      name: p.name.trim().slice(0, 60),
      savedAt: typeof p.savedAt === 'string' ? p.savedAt : new Date().toISOString(),
      snapshot: p.snapshot && typeof p.snapshot === 'object' ? p.snapshot : {},
    });
  }
  return out;
}

export function validateConfig(raw, current = createDefaultConfig(), { allowZeroPorts = false } = {}) {
  const base = structuredClone(current);
  if (!raw || typeof raw !== 'object') return base;

  if (raw.source && typeof raw.source === 'object') {
    const s = raw.source;
    if (s.mode !== undefined) {
      if (!SOURCE_MODES.includes(s.mode)) throw new TypeError('Invalid source mode.');
      base.source.mode = s.mode;
    }
    if (s.url !== undefined) base.source.url = validOriginUrl(s.url, base.source.url);
    if (s.portalPath !== undefined) base.source.portalPath = validPath(s.portalPath, base.source.portalPath);
    if (s.apiPath !== undefined) base.source.apiPath = validPath(s.apiPath, base.source.apiPath);
    if (s.timeoutMs !== undefined) {
      const t = Number(s.timeoutMs);
      if (!Number.isFinite(t) || t < 500 || t > 60000) throw new RangeError('Timeout must be between 500 and 60000 ms.');
      base.source.timeoutMs = Math.round(t);
    }
    if (s.followRedirects !== undefined) base.source.followRedirects = Boolean(s.followRedirects);
    if (s.redirectCacheSeconds !== undefined) {
      const ttl = Number(s.redirectCacheSeconds);
      if (!Number.isFinite(ttl) || ttl < 0 || ttl > 86400) {
        throw new RangeError('Redirect cache TTL must be between 0 and 86400 seconds.');
      }
      base.source.redirectCacheSeconds = Math.round(ttl);
    }
    if (s.rejectUnauthorized !== undefined) base.source.rejectUnauthorized = Boolean(s.rejectUnauthorized);
    if (s.userAgent !== undefined) base.source.userAgent = String(s.userAgent ?? '').replace(/[\r\n]/g, '').slice(0, 300);
    if (s.extraHeaders !== undefined) base.source.extraHeaders = sanitizeHeaders(s.extraHeaders);
  }

  if (raw.mockSource && typeof raw.mockSource === 'object') {
    const m = raw.mockSource;
    if (m.enabled !== undefined) base.mockSource.enabled = Boolean(m.enabled);
    if (m.host !== undefined) base.mockSource.host = validBindHost(m.host, base.mockSource.host);
    if (m.port !== undefined) base.mockSource.port = validPort(m.port, base.mockSource.port, allowZeroPorts);
    if (m.enforceMacRegistry !== undefined) base.mockSource.enforceMacRegistry = Boolean(m.enforceMacRegistry);
    if (m.requireToken !== undefined) base.mockSource.requireToken = Boolean(m.requireToken);
    if (m.stbType !== undefined) base.mockSource.stbType = String(m.stbType || 'MAG254').trim().slice(0, 40) || 'MAG254';
    if (m.portalName !== undefined) base.mockSource.portalName = String(m.portalName || 'KPTV Stalker Mock').trim().slice(0, 80);
  }

  if (raw.forwarder && typeof raw.forwarder === 'object') {
    const f = raw.forwarder;
    if (f.enabled !== undefined) base.forwarder.enabled = Boolean(f.enabled);
    if (f.bindHost !== undefined) base.forwarder.bindHost = validBindHost(f.bindHost, base.forwarder.bindHost);
    if (f.port !== undefined) base.forwarder.port = validPort(f.port, base.forwarder.port, allowZeroPorts);
    if (f.publicUrl !== undefined) {
      const trimmed = String(f.publicUrl ?? '').trim();
      if (!trimmed) {
        base.forwarder.publicUrl = '';
      } else {
        const parsed = parseSourceUrl(trimmed);
        if (!parsed) throw new TypeError('Public forwarding URL must be a valid domain or IP URL (e.g. http://mybox.dynu.net:8796 or https://mybox.dynu.net).');
        base.forwarder.publicUrl = parsed.origin;
      }
    }
    if (f.trustProxy !== undefined) base.forwarder.trustProxy = Boolean(f.trustProxy);
    if (f.rewriteUrls !== undefined) base.forwarder.rewriteUrls = Boolean(f.rewriteUrls);
    if (f.preserveHost !== undefined) base.forwarder.preserveHost = Boolean(f.preserveHost);
    if (f.allowedClientIps !== undefined) base.forwarder.allowedClientIps = sanitizeIpList(f.allowedClientIps);
    if (f.logBodies !== undefined) base.forwarder.logBodies = Boolean(f.logBodies);
  }

  if (raw.mac && typeof raw.mac === 'object') {
    const mc = raw.mac;
    if (mc.mode !== undefined) {
      if (!MAC_MODES.includes(mc.mode)) throw new TypeError('Invalid MAC handling mode.');
      base.mac.mode = mc.mode;
    }
    if (mc.activeMac !== undefined) {
      const normalized = normalizeMac(mc.activeMac);
      if (!normalized) throw new TypeError('Active MAC must be a valid MAC address (e.g. 00:1A:79:00:00:01).');
      base.mac.activeMac = normalized;
    }
    if (mc.sendInCookie !== undefined) base.mac.sendInCookie = Boolean(mc.sendInCookie);
    if (mc.sendInQuery !== undefined) base.mac.sendInQuery = Boolean(mc.sendInQuery);
    if (mc.urlEncodeCookie !== undefined) base.mac.urlEncodeCookie = Boolean(mc.urlEncodeCookie);
    if (mc.uppercase !== undefined) base.mac.uppercase = Boolean(mc.uppercase);
    if (mc.addDiagnosticHeader !== undefined) base.mac.addDiagnosticHeader = Boolean(mc.addDiagnosticHeader);
    if (mc.enforceAllowedMacs !== undefined) base.mac.enforceAllowedMacs = Boolean(mc.enforceAllowedMacs);
    if (mc.profiles !== undefined) base.mac.profiles = sanitizeProfiles(mc.profiles, base.mac.profiles);
  }

  if (raw.presets !== undefined) {
    base.presets = sanitizePresets(raw.presets);
  }

  return base;
}

export async function loadConfig(configPath = DEFAULT_CONFIG_PATH) {
  const defaults = createDefaultConfig();
  if (!configPath) return defaults;
  try {
    const text = await readFile(configPath, 'utf8');
    return validateConfig(JSON.parse(text), defaults);
  } catch (error) {
    if (error.code === 'ENOENT') return defaults;
    return defaults;
  }
}

export async function saveConfig(config, configPath = DEFAULT_CONFIG_PATH) {
  if (!configPath) return;
  await mkdir(dirname(configPath), { recursive: true });
  const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(config, null, 2) + '\n', 'utf8');
  await rename(tmp, configPath);
}
