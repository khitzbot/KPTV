import { createHash } from 'node:crypto';

// Deterministic Stalker/Ministra device identity derived from a MAC address.
// Verified live against the gprod portal with MAC 12:34:56:78:90:02:
//   get_profile -> status 0 (Tester666), get_all_channels -> 7434 channels.
// Algorithm source: ref-iptv/stalker.py (generate_serial / generate_device_id /
// generate_signature / generate_metrics) plus the proven probe-mac02.mjs recipe.
//
// The identity is a pure function of the MAC, so every request for the same
// forwarded MAC always presents the same sn / device_id / signature, which is
// exactly the consistency the server requires when
// enable_device_id_validation = true (device-conflict lockout otherwise).

function hex(algo, value) {
  return createHash(algo).update(value, 'utf8').digest('hex');
}

/**
 * Compute the full spoofing identity for a MAC address.
 *
 * @param {string} mac Normalized MAC string, e.g. "12:34:56:78:90:02".
 * @param {object} [options]
 * @param {string} [options.random] Optional 40-char lowercase hex seed for
 *   metrics.random; defaults to a deterministic per-MAC value.
 * @returns {{
 *   serial: string,        // MD5(mac)[:13].toUpperCase()
 *   deviceId: string,      // SHA256(mac).toUpperCase() (== device_id1 == device_id2)
 *   signature: string,     // SHA256(mac + serial + deviceId1 + deviceId2).toUpperCase()
 *   hwVersion2: string,    // SHA1(mac) lowercase
 *   metrics: string,       // compact JSON string sent as the `metrics` param
 *   random: string
 * }}
 */
export function computeIdentity(mac, options = {}) {
  const serial = hex('md5', mac).slice(0, 13).toUpperCase();
  const deviceId = hex('sha256', mac).toUpperCase();
  const signature = hex('sha256', `${mac}${serial}${deviceId}${deviceId}`).toUpperCase();
  const hwVersion2 = hex('sha1', mac);
  const random = options.random ?? hex('sha256', `${mac}:stalker-random`).slice(0, 40);
  const metrics = JSON.stringify({
    mac,
    sn: serial,
    type: 'STB',
    model: 'MAG250',
    uid: '',
    random,
  });
  return { serial, deviceId, signature, hwVersion2, metrics, random };
}

/**
 * Rewrite the identity-bearing query params on a URL (in place) when they are
 * present. Params not sent by the client are left untouched; the Stalker API
 * only requires these fields on the stb handshake/profile/channel calls.
 *
 * @param {URL} targetUrl
 * @param {string} mac
 * @param {object} [options]
 * @returns {string[]} list of param names that were rewritten
 */
export function rewriteIdentityParams(targetUrl, mac, options = {}) {
  const identity = computeIdentity(mac, options);
  const map = {
    sn: identity.serial,
    device_id: identity.deviceId,
    device_id2: identity.deviceId,
    signature: identity.signature,
    metrics: identity.metrics,
    hw_version_2: identity.hwVersion2,
  };
  const rewritten = [];
  for (const [key, value] of Object.entries(map)) {
    if (targetUrl.searchParams.has(key)) {
      targetUrl.searchParams.set(key, value);
      rewritten.push(key);
    }
  }
  return rewritten;
}
