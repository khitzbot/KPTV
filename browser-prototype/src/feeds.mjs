import dns from 'node:dns';
import https from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHANNELS = 2000;
const MAX_URL = 8192;
const BAD_ADDRESS = 'Use a public HTTPS address on port 443 without a username or password.';
const TOO_LARGE = 'The playlist exceeds 2 MiB.';
const INVALID = 'The source must be a valid UTF-8 M3U playlist or HLS manifest.';
const UNSUPPORTED = 'This HLS manifest uses unsupported features.';

export class FeedError extends Error {
  name = 'FeedError';
}

function isPublic(address) {
  if (!isIP(address)) return false;
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' &&
    (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3));
}

function checkedUrl(input, base) {
  if (typeof input !== 'string' || !input || input.length > MAX_URL ||
      /[\s\\\x00-\x1f\x7f]/.test(input) || /^(?:https:)?\/\/[^/?#]*@/i.test(input) ||
      /^https:(?!\/\/[^/])/i.test(input)) {
    throw new FeedError(BAD_ADDRESS);
  }
  const url = URL.parse(input, base);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.href.length > MAX_URL) throw new FeedError(BAD_ADDRESS);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host) ? !isPublic(host) :
    !host.includes('.') || /(?:^|\.)(?:localhost|local|lan|internal|home\.arpa|onion)$/i.test(host)) {
    throw new FeedError(BAD_ADDRESS);
  }
  url.hash = '';
  return url;
}

// Return the vetted addresses directly to the socket. A second DNS lookup
// between the check and the connection would invalidate the check.
function publicLookup(host, options, callback) {
  dns.lookup(host, { all: true }, (error, answers) => {
    if (error || !answers?.length) return callback(new FeedError('Could not resolve the source host.'));
    if (answers.some(({ address }) => !isPublic(address))) return callback(new FeedError(BAD_ADDRESS));
    if (options.all) return callback(null, answers);
    callback(null, answers[0].address, answers[0].family);
  });
}

function open(url, headers, signal) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      agent: false, lookup: publicLookup, rejectUnauthorized: true, headers, signal,
    }, resolve);
    req.setTimeout(12_000, () => req.destroy(new FeedError('The source timed out.')));
    req.on('error', reject);
  });
}

export async function fetchPublic(url, { range, signal } = {}) {
  const headers = { 'accept-encoding': 'identity' };
  if (range !== undefined) {
    if (typeof range !== 'string' || !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)) {
      throw new FeedError('Invalid byte range.');
    }
    headers.range = range;
  }
  const deadline = AbortSignal.timeout(30_000);
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    let target = checkedUrl(url);
    for (let redirects = 0; ; redirects++) {
      const stream = await open(target, headers, abort);
      const { statusCode: status, headers: responseHeaders } = stream;
      if ([301, 302, 303, 307, 308].includes(status)) {
        stream.destroy();
        if (redirects >= 4) throw new FeedError('The source redirected too many times.');
        target = checkedUrl(responseHeaders.location, target);
        continue;
      }
      if (responseHeaders['content-encoding'] && responseHeaders['content-encoding'] !== 'identity') {
        stream.destroy();
        throw new FeedError('The source returned unsupported compression.');
      }
      return { stream, status, headers: responseHeaders, url: target.href };
    }
  } catch (error) {
    if (error instanceof FeedError) throw error;
    if (abort.aborted) throw new FeedError(deadline.aborted ? 'The source timed out.' : 'Request cancelled.');
    throw new FeedError('Could not reach the source over HTTPS.');
  }
}

export async function readManifest(stream) {
  let size = 0;
  const buffers = [];
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BYTES) throw new FeedError(TOO_LARGE);
      buffers.push(bytes);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers, size));
  } catch (error) {
    if (error instanceof FeedError) throw error;
    throw new FeedError('Could not read the source as a complete UTF-8 playlist.');
  }
}

function linesOf(text) {
  if (typeof text !== 'string') throw new FeedError(INVALID);
  if (Buffer.byteLength(text) > MAX_BYTES) throw new FeedError(TOO_LARGE);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw new FeedError(INVALID);
  const lines = text.trim().split(/\r\n?|\n/, 50_001);
  if (lines.length > 50_000 || lines.some(line => line.length > 16_384)) throw new FeedError(INVALID);
  if (!/^#EXTM3U(?:\s|$)/.test(lines[0])) throw new FeedError(INVALID);
  return lines.slice(1).map(line => line.trim()).filter(Boolean);
}

function label(value, fallback) {
  if (typeof value !== 'string' || /[\x00-\x1f\u2028\u2029]|\/\//.test(value)) return fallback;
  return value.trim().slice(0, 160) || fallback;
}

function channelInfo(line) {
  // Commas inside quoted attributes (e.g. group-title="News, Local") are data.
  const meta = /^#EXTINF:((?:[^",]|"[^"]*")*),(.*)$/.exec(line);
  if (!meta) return null;
  const group = /\bgroup-title\s*=\s*"([^"]*)"/i.exec(meta[1])?.[1];
  const title = /\btvg-name\s*=\s*"([^"]*)"/i.exec(meta[1])?.[1];
  return { name: label(meta[2], label(title, 'Untitled channel')), group: label(group, 'Other') };
}

export async function importFeed({ text, url, name } = {}, fetcher = fetchPublic) {
  if ((url !== undefined && typeof url !== 'string') ||
      (text !== undefined && typeof text !== 'string')) throw new FeedError(INVALID);
  const entryPoint = url ? checkedUrl(url.trim()) : undefined;
  let base = entryPoint;
  if (!text?.trim()) {
    if (!base) throw new FeedError('Enter a playlist URL or choose an M3U file.');
    try {
      const response = await fetcher(base.href);
      try {
        if (response.status !== 200) throw new FeedError('The source did not return a playlist.');
        base = checkedUrl(response.url);
        text = await readManifest(response.stream);
      } finally {
        response.stream.destroy();
      }
    } catch (error) {
      if (error instanceof FeedError) throw error;
      throw new FeedError('Could not download the playlist.');
    }
  }
  const lines = linesOf(text);
  if (lines.some(line => line.startsWith('#EXT-X-'))) {
    if (!base) throw new FeedError('For a single HLS stream, enter its HTTPS URL instead of uploading the file.');
    rewriteManifest(text, base.href, () => 'local');
    // Keep the original entry point so the provider can refresh redirects.
    return { channels: [{ name: label(name, 'HLS stream'), group: 'Other', url: entryPoint.href }], skipped: 0 };
  }
  const channels = [];
  const seen = new Set();
  let skipped = 0;
  let info;
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      if (info) skipped++;
      info = channelInfo(line);
      continue;
    }
    if (line.startsWith('#')) continue;
    const details = info;
    info = null;
    if (!details || channels.length >= MAX_CHANNELS) { skipped++; continue; }
    try {
      const entry = checkedUrl(line.replace(/^ffmpeg\s+/i, ''), base);
      if (seen.has(entry.href) || /\.(?:mpd|ts|mp4|webm|mp3|mkv|avi|mov|flv|aac)$/i.test(entry.pathname)) {
        skipped++;
        continue;
      }
      channels.push({ ...details, url: entry.href });
      seen.add(entry.href);
    } catch (error) {
      if (!(error instanceof FeedError)) throw error;
      skipped++;
    }
  }
  if (info) skipped++;
  if (!channels.length) throw new FeedError('No compatible channels found. Use an M3U list with public HTTPS HLS streams.');
  return { channels, skipped };
}

// A strict subset of ordinary HLS. New tags can carry extra resource URLs,
// so an unrecognised extension must never pass through to the player.
const plainTags = [
  /^#EXT-X-(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|BITRATE):\d+$/,
  /^#EXT-X-(?:DISCONTINUITY|GAP|INDEPENDENT-SEGMENTS|I-FRAMES-ONLY|ENDLIST)$/,
  /^#EXT-X-PLAYLIST-TYPE:(?:EVENT|VOD)$/,
  /^#EXT-X-BYTERANGE:\d+(?:@\d+)?$/,
  /^#EXT-X-PROGRAM-DATE-TIME:[\dTtZz.+:-]+$/,
];
const attrTag = /^#EXT-X-(STREAM-INF|I-FRAME-STREAM-INF|MEDIA|MAP|START):(.+)$/;
const hasSource = /(?:\/\/|:\s*\/|\{\$)/;

function attributes(tag, source, link) {
  const token = /([A-Z][A-Z0-9-]*)=("[^"]*"|[^"\s,]+)(,|$)/y;
  const seen = new Set();
  const fields = [];
  while (token.lastIndex < source.length) {
    const match = token.exec(source);
    if (!match || seen.has(match[1])) throw new FeedError(UNSUPPORTED);
    const [, key, value] = match;
    seen.add(key);
    if (key === 'URI') {
      if (!['MEDIA', 'MAP', 'I-FRAME-STREAM-INF'].includes(tag) || !value.startsWith('"')) {
        throw new FeedError(UNSUPPORTED);
      }
      const path = link(value.slice(1, -1), tag === 'MAP' ? 'segment' : 'playlist');
      fields.push('URI="' + path + '"');
    } else {
      if (/(?:URI|URL)/.test(key) || hasSource.test(value)) throw new FeedError(UNSUPPORTED);
      fields.push(key + '=' + value);
    }
  }
  if ((tag === 'MAP' || tag === 'I-FRAME-STREAM-INF') && !seen.has('URI')) throw new FeedError(UNSUPPORTED);
  return '#EXT-X-' + tag + ':' + fields.join(',');
}

export function rewriteManifest(text, baseUrl, route) {
  const base = checkedUrl(baseUrl);
  const lines = linesOf(text);
  const output = ['#EXTM3U'];
  let pending;
  let playlistType;
  let count = 0;
  const link = (raw, kind) => {
    if (playlistType && playlistType !== kind) throw new FeedError(INVALID);
    playlistType = kind;
    if (raw.includes('{$') || ++count > 10_000) throw new FeedError(UNSUPPORTED);
    return route(checkedUrl(raw, base).href, kind);
  };
  for (const line of lines) {
    if (!line.startsWith('#')) {
      if (!pending) throw new FeedError(INVALID);
      output.push(link(line, pending));
      pending = undefined;
      continue;
    }
    if (!line.startsWith('#EXT')) continue; // Discard vendor comments.
    if (line === '#EXT-X-KEY:METHOD=NONE') continue;
    if (/^#EXT-X-(?:KEY|SESSION-KEY):/.test(line)) {
      throw new FeedError('Encrypted HLS and DRM streams require the provider’s player.');
    }
    if (/^#EXT-X-(?:PART|SERVER-CONTROL|PRELOAD-HINT|RENDITION-REPORT|SKIP)/.test(line)) {
      throw new FeedError('Low-latency HLS is not supported.');
    }
    if (plainTags.some(pattern => pattern.test(line))) { output.push(line); continue; }
    const duration = /^#EXTINF:(\d+(?:\.\d+)?),/.exec(line);
    if (duration) {
      if (pending) throw new FeedError(INVALID);
      pending = 'segment';
      output.push('#EXTINF:' + duration[1] + ',');
      continue;
    }
    const match = attrTag.exec(line);
    if (!match) throw new FeedError(UNSUPPORTED);
    if (match[1] === 'STREAM-INF') {
      if (pending) throw new FeedError(INVALID);
      pending = 'playlist';
    }
    output.push(attributes(match[1], match[2], link));
  }
  if (pending || !count) throw new FeedError(INVALID);
  return output.join('\n') + '\n';
}
