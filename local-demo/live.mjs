const channels = new Set(['ridge', 'tide', 'orbit']);
const segmentMs = 2000;
const parts = 5;
const windowSize = 6;

// All segments are prerecorded. At server start the window already contains
// six complete segments, so a player can buffer without waiting for a cycle.
export function livePlaylist(channelId, elapsedMs) {
  if (!channels.has(channelId)) throw new RangeError('Unknown demo channel');
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Expected non-negative elapsed milliseconds');
  }
  const first = Math.floor(elapsedMs / segmentMs);
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:' + first,
    '#EXT-X-DISCONTINUITY-SEQUENCE:' + Math.floor(first / parts),
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];
  for (let n = first; n < first + windowSize; n++) {
    const part = n % parts;
    // A reset at the left edge is already counted in DISCONTINUITY-SEQUENCE.
    if (part === 0 && n !== first) lines.push('#EXT-X-DISCONTINUITY');
    lines.push('#EXTINF:2.000000,', '/sample/' + channelId + '/part0' + part + '.ts?v=' + n);
  }
  return lines.join('\n') + '\n';
}
