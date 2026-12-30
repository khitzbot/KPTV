# KPTV — Custom UI Layer Handoff

**Audience:** an engineer (human or AI) building a custom UI layer on top of the KPTV Stalker portal gateway.
**What this document is:** the full integration contract — the endpoints a client (MAG box or custom UI) can call, the response shapes, and exactly how the gateway transforms requests/responses in transit.
**Source of truth:** the code in [`stalker-manager/`](stalker-manager/) (verified line-level, see [Verification appendix](#verification-appendix)).

---

## 1. Architecture and ports

```
MAG254 boxes / custom UI
        │  https://1.kptv.me/stalker_portal/c/   (via Cloudflare Tunnel)
        │  or  http://10.2.88.189:8796/stalker_portal/c/   (LAN fallback)
        ▼
┌─────────────────────────────────────────────┐
│  Forwarder (stalker-manager/forwarder.mjs)  │
│  0.0.0.0:8796                               │
│  • MAC override + identity binding          │
│  • URL rewriting to public origin           │
│  • header sanitation (proxy/CF-safe)        │
└──────────────────┬──────────────────────────┘
                   ▼
   Upstream Stalker portal: https://new.gprod.co/stalker_portal/...
```

| Port | Service | Bind | Purpose |
|------|---------|------|---------|
| **8796** | Forwarder | `0.0.0.0` | Box-facing portal surface. All client traffic goes here. |
| **8797** | Mock Stalker (`mock-stalker.mjs`) | `127.0.0.1` | Local mock portal for UI development without upstream. MAC-registry enforced. |
| **8798** | Manager admin (`server.mjs`) | local | Admin REST + SSE API, dashboard, log API. **Local-only: non-local requests get 403.** |

The gateway is a single Node process (`node server.mjs`) that hosts all three. Node binary in use: `C:\Users\kepat\.codex\design-sources\runtime\node.exe`.

---

## 2. Box-facing portal surface (what a UI client can call)

All paths below are relative to the public base, e.g. `https://1.kptv.me/stalker_portal/c/`. The box is configured with exactly this URL.

### 2.1 Routes

| Path | Description |
|------|-------------|
| `index.php` | Portal landing (HTML) — what the box boots into. |
| `portal.php?format=json&action=<action>&mac=<MAC>` | **JSON API** (primary contract). `load.php` is an accepted alias of the same handler. |
| `art/{name}.jpg` | Channel artwork (binary, streamed unmodified). |
| `stream/{...}/index.m3u8` | HLS playlist (URLs inside are rewritten to the public origin). |
| `stream/{...}/part00.ts` … `part04.ts` | HLS segments (binary, streamed). |

### 2.2 JSON API actions (observed in use)

| `action` | Returns |
|----------|---------|
| `get_profile` | `{ status: 0, data: { profile: {...}, user: { username: "Tester666", ... } } }` — account/entitlement profile for the MAC. |
| `get_all_channels` | Full channel array for the device type. **`type=stb` → 14 channels; `type=itv` → full list (~7 500+ channels).** Verified both ways against the live upstream. |
| `get_channel_list` | Channel list variant used by player UIs. |
| `get_stream_info` | Playable stream info for a channel id. |
| `get_short_token` | Short-lived token for authenticated calls. |

`status: 0` means success (Stalker convention); non-zero is a service-level error.

### 2.3 Channel object shape (reference, from the mock which mirrors upstream)

```json
{
  "id": 1,
  "name": "Channel name",
  "image": "/art/1.jpg",
  "epg_channel_id": 1
}
```

Artwork paths in channel objects are portal-relative and resolve under the same public base (the rewrite rules in §4 guarantee a UI never sees an upstream-origin image URL).

### 2.4 Mock portal (port 8797) — for UI development

Same API surface, no upstream needed:
- `GET /health` → `{ status: "ok", mock: true, stbType: "MAG254" }`
- Same `portal.php` / `load.php` JSON actions, same route shapes (art, `index.m3u8`, `part0[0-4].ts`).
- `enforceMacRegistry: true` — only MACs in `mac.profiles` are served (revoked profile → 403 denied).
- Configured `stbType: "MAG254"`, `requireToken: false`.

Develop the custom UI against `http://127.0.0.1:8797/stalker_portal/c/` and it will match production shapes.

---

## 3. Device identity behavior (how requests are presented upstream)

The gateway binds every forwarded request to a single active MAC and presents a **consistent, MAC-derived device identity** to the upstream portal. This is the contract a UI layer must respect:

- **Active MAC:** `12:34:56:78:90:03` (`mac.mode: "override"`). Every request forwarded upstream carries this MAC, regardless of the MAC (if any) in the incoming request. Delivery: cookie (`sendInCookie: true`, URL-encoded, uppercase), not query.
- **Why:** the upstream portal runs with `enable_device_id_validation` enabled — it requires a *consistent* identity per MAC. Inconsistent identity values for the same MAC trigger a device-conflict lockout. So the identity is a **pure function of the MAC** (see algorithm below): every request for a given MAC always presents identical `sn` / `device_id` / `signature`.
- **Verified live:** MAC `12:34:56:78:90:02` presented this way returns `get_profile → status 0` (user `Tester666`) and `get_all_channels → 7 434 channels` against the real gprod portal.

### Identity derivation (from `stalker-manager/identity.mjs`)

For a normalized MAC `mac` (e.g. `12:34:56:78:90:03`):

| Param (query, rewritten if present) | Value |
|------|-------|
| `sn` | `MD5(mac).hex[:13].toUpperCase()` |
| `device_id` | `SHA256(mac).hex.toUpperCase()` |
| `device_id2` | same as `device_id` |
| `signature` | `SHA256(mac + sn + device_id + device_id2).hex.toUpperCase()` |
| `hw_version_2` | `SHA1(mac).hex` (lowercase) |
| `metrics` | compact JSON: `{"mac":mac,"sn":sn,"type":"STB","model":"MAG250","uid":"","random":<seed>}` where `<seed>` is 40 lowercase hex chars — deterministic per MAC by default (`SHA256(mac + ":stalker-random")[:40]`), overridable via a captured server seed |

**Behavior details (important for a UI layer):**

- The gateway rewrites these params **only when the client already sent them** (`rewriteIdentityParams` leaves absent params untouched). The Stalker API only requires these fields on the stb handshake / profile / channel calls.
- The gateway **captures the server-issued `random` seed** from the stb handshake response and reuses it for subsequent requests for that MAC, keeping the session consistent server-side.
- If a custom UI needs a *different* identity (e.g. per-user), it must either (a) use the mock portal's MAC registry (port 8797), or (b) extend the forwarder's MAC-override logic — the upstream will lock out a MAC whose identity params are inconsistent.
- Upstream User-Agent is the MAG box agent: `Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3`.

---

## 4. Rewrite rules (what the gateway transforms in transit)

### 4.1 URL rewriting in response bodies

- `forwarder.rewriteUrls: true` (current live config).
- Applies to buffered response bodies with these MIME types (the "rewritable" set):
  `application/json`, `text/plain`, `text/html`, `text/javascript`, `application/javascript`, and mpegurl variants (`application/vnd.apple.mpegurl`, `application/x-mpegurl`, `audio/mpegurl`, `vnd.apple.mpegurl`).
- Binary bodies (art, `.ts` segments) stream through **unmodified**.
- Rewritten: any occurrence of an upstream origin (source origin, active origin, final-redirect origin) is replaced with the **forwarder origin**.

**Forwarder origin selection (forwarder.mjs lines 474–475):**
- If the incoming request is **external** (non-loopback — i.e. it came through the Cloudflare Tunnel) **and** `forwarder.publicUrl` is set → rewrite to `publicUrl`.
- Otherwise → rewrite to `http(s)://<incoming host>:<incoming port>`.

⚠️ **Current state:** `forwarder.publicUrl` is `""` in `manager-config.json`. Once the tunnel is live it **must** be set to `https://1.kptv.me` (admin: `PUT :8798/api/config`, or edit `manager-config.json` + restart). Until then, box traffic arriving via Cloudflare would be rewritten to `http://1.kptv.me` (port 80, wrong scheme) — a UI client would get 301/403 from Cloudflare. The dashboard exposes this as the "Public External URL" field (`public/index.html`, with a Cloudflare Tunnel guide at lines 105–111).

### 4.2 `Location` header rewriting

Redirect `Location` values starting with any upstream origin are rewritten to the forwarder origin (forwarder.mjs lines 708–716).

### 4.3 Host header

- `preserveHost: false` → the upstream receives the **upstream's own** `Host` header (current upstream host), not the box's/CF's host. Upstream sees a normal direct-portal request.

### 4.4 Request header sanitation (proxy safety)

Before forwarding, the gateway strips hop-by-hop headers **and** Cloudflare/proxy loop headers (forwarder.mjs lines 15–36): `cdn-loop`, `cf-connecting-ip`, `cf-ipcountry`, `cf-ray`, `cf-visitor`, `cf-worker`, `cf-ew-via`, `true-client-ip`, `x-forwarded-*`. This is what makes the Cloudflare Tunnel path safe from header loops and from the upstream reacting to proxy metadata. `trustProxy: true` is set on the forwarder side for x-forwarded handling.

Response side: hop-by-hop headers are stripped before returning to the client.

### 4.5 Body size limit

- `MAX_REWRITE_BYTES = 16 MiB`. Response bodies ≤ 16 MiB are buffered and rewritten; bodies **above** 16 MiB are not rewritten (and for streaming responses, dropped with a logged `Response body exceeded 16777216 bytes and was dropped.`). All normal portal payloads (profiles, channel lists — the 7 512-channel full list is the largest tested and buffers fine) are well under the limit.

---

## 5. Redirect behavior

- `followRedirects: true`, max **5 hops** (forwarder.mjs lines 427–445).
- `POST → GET` conversion on 301/302/303 (standard client behavior).
- **Redirect cache:** 300 s (`redirectCacheSeconds`), keyed by URL+method; cache entries are only honored when `entryUrl === source.url` (prevents cross-source contamination when switching upstreams).
- `timeoutMs: 10000` per upstream request; `rejectUnauthorized: true` (strict TLS to upstream).

---

## 6. Admin & logging API (port 8798, local-only)

Base: `http://127.0.0.1:8798` (403 for non-local source IPs).

| Method & path | Purpose |
|---------------|---------|
| `GET /api/state` | Forwarder/mock state, active MAC, upstream config. |
| `GET /api/events` | SSE stream of gateway events. |
| `GET /api/logs` | Request/response logs (bodies included — `logBodies: true`). |
| `DELETE /api/logs` | Clear logs. |
| `GET /api/config` / `PUT /api/config` | Read / write config (incl. `forwarder.publicUrl`). `PUT .../api/config/reset` restores defaults. |
| `POST /api/forwarder/start` / `stop` | Toggle forwarder. |
| `POST /api/mock/start` / `stop` | Toggle mock. |
| `POST /api/mac/generate` | Generate a new test MAC. |
| `GET /api/mac/active` | Current active MAC. |
| `POST /api/stats/reset` | Reset counters. |

Dashboard: `http://127.0.0.1:8798/` (single page, `public/index.html`).

**Log entries capture:** method, path, upstream URL, status codes, timing, and request/response bodies (up to the 16 MiB buffer). This is the primary debugging surface — e.g. evidence for the stb/itv channel-count comparison lives at `C:\Users\kepat\AppData\Local/Temp\opencode\gwlogs-compare.json`.

---

## 7. Configuration reference (`stalker-manager/manager-config.json`)

```jsonc
{
  "source": {
    "mode": "custom",
    "url": "https://new.gprod.co/stalker_portal/c/",
    "portalPath": "/stalker_portal/c/",
    "apiPath": "/stalker_portal/server/load.php",
    "timeoutMs": 10000,
    "followRedirects": true,
    "redirectCacheSeconds": 300,
    "rejectUnauthorized": true,
    "userAgent": "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3",
    "extraHeaders": {}
  },
  "mockSource": { "enabled": true, "host": "127.0.0.1", "port": 8797,
                  "enforceMacRegistry": true, "requireToken": false,
                  "stbType": "MAG254", "portalName": "KPTV Stalker Mock" },
  "forwarder": { "enabled": true, "bindHost": "0.0.0.0", "port": 8796,
                 "publicUrl": "",                 // ← set to https://1.kptv.me when tunnel live
                 "trustProxy": true, "rewriteUrls": true,
                 "preserveHost": false, "allowedClientIps": [], "logBodies": true },
  "mac": { "mode": "override", "activeMac": "12:34:56:78:90:03",
           "sendInCookie": true, "sendInQuery": false,
           "urlEncodeCookie": true, "uppercase": true,
           "enforceAllowedMacs": false,
           "profiles": [ /* mag-primary, mag-secondary, mag-blocked (revoked), one test MAC */ ] }
}
```

Config validation lives in `stalker-manager/config.mjs` (MAC modes, schema checks, `DEFAULT_CONFIG_PATH`).

---

## 8. Public URL / Cloudflare Tunnel — status & open items

**Target box URL:** `https://1.kptv.me/stalker_portal/c/` (always-HTTPS via Cloudflare Tunnel; no port-forwarding, no IP drift).

Current state (as of this writing):
- ✅ Tunnel path chosen and locked in; hostname `1.kptv.me` reserved (apex `kptv.me` kept free for a website).
- ✅ `cloudflared` v2026.12.2 downloaded at `C:\Codex\LocalLLM\.state\tools\cloudflared\2026.12.2\win32-x64\cloudflared.exe` (no `~\.cloudflared` config yet).
- ⏳ Zone activation: `kptv.me` still on IONOS NS; needs 2 `*.ns.cloudflare.com` nameservers + IONOS swap.
- ⏳ Tunnel creation: `cloudflared tunnel create kptv`, route `1.kptv.me → http://127.0.0.1:8796`, cloudflared started (token or `cloudflared tunnel login`). Tunnel needs outbound **UDP 7844**.
- ⏳ `forwarder.publicUrl` = `""` → set to `https://1.kptv.me` after the zone is active.
- ⏳ **One-box HTTPS test** — cert validation is the only real unknown; same firmware across boxes, so one pass means all pass.
- Fallback while waiting: LAN `http://10.2.88.189:8796/stalker_portal/c/` (box IP `10.2.88.189`). Egress IP `187.15.139.169` (1&1/IONOS) recorded as fallback reference only.
- Ops note: the gateway process has died silently once (manager process exit → nothing listening on 8796–8798). First check listeners before suspecting config; restart = kill node PID, re-run `server.mjs`. Optional: Windows startup tasks for cloudflared + manager.

**What a UI layer should assume:** the public origin is `https://1.kptv.me` (portal base `/stalker_portal/c/`); all relative URLs in responses resolve against it after rewrite. During the tunnel window, the same contract is served from the LAN origin.

---

## 9. Verified facts & evidence

| Fact | Evidence |
|------|----------|
| `type=stb` → 14 channels; `type=itv` → 7 512 channels, via the live upstream through the forwarder | `C:\Users\kepat\AppData\Local\Temp\opencode\gwlogs-compare.json` (11.3 MB captured logs), commit `28ec1af` |
| MAG simulator full connect flow: `connected: true`, `channels: 7512`, `bootAttempts: 1` | same evidence file; fix committed `28ec1af` (repo `main`, unpushed) |
| Identity algorithm accepted by the live gprod portal (`status 0`, user `Tester666`, 7 434 channels) for MAC `12:34:56:78:90:02` | `identity.mjs` header comment + live probe; algorithm in `identity.mjs` (this repo) |
| External (Cloudflare, `cdn-loop: cloudflare`) requests get rewritten to `publicUrl` | `stalker-manager/test/manager.test.mjs` lines 476–483 |
| Full channel list (7 512) buffers and rewrites under the 16 MiB limit | `gwlogs-compare.json` (largest body observed) |
| Gateway currently serving 200 at `http://127.0.0.1:8796/stalker_portal/c/` | live check this session |
| Reference GREEN probe for the full gateway path | `C:\Users\kepat\AppData\Local\Temp\opencode\probe-gateway.mjs` |

Repo: `https://github.com/khitzbot/KPTV.git`, `main` @ `28ec1af` (committed, unpushed).

---

## 10. Suggested build order for the custom UI layer

1. **Develop against the mock** (`http://127.0.0.1:8797/stalker_portal/c/`) — stable, local, no upstream, MAC registry already in place (use `00:1A:79:00:00:01`, the active profile).
2. **Port to the production base** (`https://1.kptv.me/stalker_portal/c/`, or the LAN origin while the tunnel window is open) — the rewrite rules guarantee relative URLs resolve to the base you called.
3. **Use the JSON API** (`portal.php?format=json&action=...`), not the HTML landing. Handle `status !== 0` as service errors.
4. **Debug via `:8798/api/logs`** — full request/response bodies are captured.
5. If per-user identities are ever needed, extend the MAC-override layer (and register MACs in `mac.profiles`) — do not hand-roll identity params against the live upstream; the validation lockout is unforgiving.
