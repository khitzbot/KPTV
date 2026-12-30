# HANDOFF — KPTV Stalker MAG-box gateway

**Repo:** `C:\KPTV\kptv` · **Branch:** `main` · **HEAD:** `28ec1af` (pushed, merged) — full chain GREEN, simulator verified
**Gateway:** `stalker-manager/` · **Manager running** in background shell `sh_2c897aa950018aNxy5iLim1ifm` (PID holding 8796: 33604)
**UI-layer integration contract:** [`UI-LAYER-HANDOFF.md`](UI-LAYER-HANDOFF.md) — endpoints, response shapes, rewrite rules, auth/identity behavior (verified line-level)

## Goal
MAC-spoofing gateway so many MAG boxes share one whitelisted MAC against the live Stalker portal (new.gprod.co). One box = one device. Gateway sits between box and portal, rewriting identity params + response URLs.

## Status
- **Working now:** full-chain GREEN via loopback, LAN IP `10.2.88.189`, and box-ready URL (evidence `probe-gw-lan-final.txt`: handshake 200 → profile `status:0 name=Test6666` → channels **7448**). Later simulator verification on the same chain: **7512** channels (evidence `gwlogs-compare.json`), commit `28ec1af`.
- **Firewall:** inbound Allow rule for TCP **8796** (all profiles) is in place and verified (allow rule exists; `show rule name=all` confirms LocalPort 8796 TCP In Allow Any→Any).
- **Ready for physical box:** `http://10.2.88.189:8796/stalker_portal/c/` (LAN fallback); tunnel path `https://1.kptv.me/stalker_portal/c/` pending Cloudflare zone activation.
- **Repo state:** `main` = `28ec1af` pushed to https://github.com/khitzbot/KPTV; PRs #1–#3 merged; UI-layer contract in `UI-LAYER-HANDOFF.md`.

## What works (verified)
1. **Identity spoofing** — `identity.mjs` computes from MAC: `serial`=MD5(mac).hex[:13].upper; `device_id`=device_id2=SHA256(mac).hex.upper; `signature`=SHA256(mac+serial+id1+id2).upper; `metrics`={mac,sn,type:"STB",model:"MAG250",uid:"",random:<40hex>}; `hw_version_2`=SHA1(mac).hex.lower. `rewriteIdentityParams` sets **only params that already exist** (no injection). Client sends MAC `:01`, portal sees `12:34:56:78:90:03` (confirmed in profile response `mac:` field).
2. **`75` trap solved** — the "Authorization failed. 75" was an **ordering** requirement: `get_all_channels` must be preceded by a full-identity `get_profile` **in the same token session**. Handshake → profile(status 0) → channels(7448) works. A stale/absent profile or a different session's token → 75.
3. **URL rewrite** — `rewriteUrls: true` rewrites portal URLs in responses back to the box's own Host (per-request via incoming Host header, forwarder.mjs:444-446), so no `publicUrl` needed for LAN.
4. **Empty-body fix** — 16 MiB cap on upstream bodies, `truncated` flag, 502 guard `{"error":"Response body too large for gateway buffering."}`.

## Config (`stalker-manager/manager-config.json`, gitignored)
- `.mac.activeMac` = `12:34:56:78:90:03`
- `forwarder.bindHost: "0.0.0.0"` (was 127.0.0.1), `publicUrl: ""`, `rewriteUrls: true`
- `sendInCookie: true`

## Ports
- **8796** forwarder/gateway — bound `0.0.0.0`, firewall inbound rule present
- **8797** mock portal
- **8798** manager UI + API (127.0.0.1) — `/api/logs` here (not 8796)
- One process serves all three (`server.mjs` boots forwarder+mock in-process)

## Restarting the manager
```powershell
& "C:\Users\kepat\.codex\design-sources\runtime\node.exe" "C:\KPTV\kptv\stalker-manager\server.mjs"   # background
# if ports busy: netstat -ano | Select-String ":879[678]\s"  → Stop-Process -Id <pid> -Force
```
Node binary: `C:\Users\kepat\.codex\design-sources\runtime\node.exe` (rejects `--trace-unhandled`).

## Key files
- `stalker-manager/forwarder.mjs` — gateway: 16 MiB cap, `truncated`, 502 guard, identity wiring (13, 608+), cookie gating (579-587), Host-based rewrite (84-109, 444-446)
- `stalker-manager/identity.mjs` — `computeIdentity` + `rewriteIdentityParams` (rewrite-only)
- `stalker-manager/server.mjs` — manager (8798); boots forwarder+mock; `/api/logs` line 192
- `stalker-manager/public/index.html` / `app.js` — UI (tab bar; Live Traffic log ring app.js:519)
- `C:\Users\kepat\AppData\Local\Temp\opencode\probe-gateway.mjs` — single-box GREEN reference (`$env:HOST` env-driven)
- `C:\Users\kepat\AppData\Local\Temp\opencode\probe-gw-lan-final.txt` — latest LAN GREEN evidence (7448 channels)
- `C:\Users\kepat\AppData\Local\Temp\opencode\ref-iptv\stalker.py` — identity gen (171-210), get_profile params (472+), headers (215-250), handshake (383-396)
- `C:\Users\kepat\AppData\Local\Temp\opencode\stalker-ministra-doc.txt` — portal doc; line 394 = auth-fail trap
- `PORTAL-RESEARCH.md` — prior Stalker/iSTB/StbEmu research

## Decisions / gotchas
- **Rewrite-only identity, no injection**: `rewriteIdentityParams` only `searchParams.has(key)` → `set`. Clients that don't send a param get no param upstream. Decided **injection vs rewrite-only** is still open for non-conformant (identity-less) clients.
- **`75` is ordering**: channels requires a prior full-identity profile in the same token session. B-handshake invalidating A's token for channels was refuted; wait-timing excluded.
- **`75`/auth failure is HTTP 200 text/plain** — portal returns `js.status` as string `"0"`. Compare `Number(pj?.js?.status) !== 0`, never `!== 0`.
- **Portal `random` varies per run** (seen `1a41043…`, `58b3457…`, `02dfde1…`) — not constant.
- **Upstream handshake can transiently 502** ("Upstream timed out after 10000 ms") — that invalidates the probe run; retry.
- **Handshake path**: `load.php?type=stb&action=handshake&token=&JsHttpRequest=1-xml` (not `handshake.php` which 404s).
- **Log ring**: `MAX_LOG_ENTRIES=120`; manager restart resets it. Dump `/api/logs` (port **8798**) to a file right after a test.
- **cloudflared PID 112428** is a separate Codex tunnel, not this gateway. LAN chosen over tunnel for the physical box.
- **LAN IP** `10.2.88.189` (gw `10.2.88.1`); other interfaces are vEthernet (OpenClawNAT, "Unidentified network")/NordLynx/OpenVPN. A NordVPN "KPTV" rule allows RemoteIP `100.94.116.33/32,100.94.198.126/32`.
- **PowerShell**: `;` not `&&`; no `head`; no `Get-NetInterface` (use `Get-NetRoute`); backticks in `node -e` strings get eaten.
- **Elevation**: `Start-Process -Verb RunAs` kept getting cancelled (SessionId 1, IsAdmin False, EnableLUA 1) — the 8796 rule is now confirmed present, so this is resolved.

## Probe MACs
- green: `12:34:56:78:90:01` (spoofed to `:03` upstream)
- red: `:01` / `:99`

## To hand off
1. Physical box → set portal URL to `http://10.2.88.189:8796/stalker_portal/c/` (LAN, same shape as `https://new.gprod.co/stalker_portal/c/`), or `https://1.kptv.me/stalker_portal/c/` once the Cloudflare zone is Active.
2. Verify from the box that handshake→profile→channels all pass (should mirror the 7448/7512 GREEN runs).
3. Optional: decide whether non-conformant (identity-less) clients get param injection or stay bare-and-75.
4. Custom UI layer → see `UI-LAYER-HANDOFF.md` for the full integration contract (endpoints, response shapes, rewrite rules, identity behavior).
