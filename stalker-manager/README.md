# KPTV Stalker / Ministra Management Console

Dedicated management UI and configurable HTTP/HTTPS forwarding server for testing Stalker and Ministra server scenarios.

## Quick start

From the repository root (Node.js 22+ with zero extra dependencies):

```bash
node stalker-manager/server.mjs
```

On Windows, double-click **`Start Manager.cmd`**.

Default local addresses:

| Service | Default Address | Purpose |
| --- | --- | --- |
| **Management Console UI** | `http://127.0.0.1:8798/` | Configure source server, forwarding server, MAC settings, presets, scenarios, and live traffic log. |
| **Forwarding Server** | `http://127.0.0.1:8796/stalker_portal/c/` | Configurable bind IP (loopback, `0.0.0.0`, or LAN adapter) and port that clients connect to. |
| **Built-in Stalker Mock Source** | `http://127.0.0.1:8797/` | Optional local Stalker/Ministra mock serving the 3 KPTV loop channels with MAC registry & Bearer token checks. |

Set `KPTV_MANAGER_PORT` to run the Management UI on a different port.

## What you can manage in the UI

- **Servers & Routing**: Switch between the built-in local Stalker mock and your own custom Stalker/Ministra server URL (`http://` or `https://`, custom ports, custom `/c/` and `/portal.php` or `/stalker_portal/server/load.php` paths, custom User-Agent, extra headers, and optional TLS verification toggle). Start, stop, or change the forwarding server's bind interface and port live.
- **MAC Address Settings**:
  - **Pass-through**: Forward the connecting client's original MAC untouched.
  - **Fallback (if missing)**: Keep the client's MAC when present; inject the Active Test MAC when missing (e.g. desktop browser or curl).
  - **Override**: Always send the Active Test MAC upstream.
  - Control Cookie vs. Query delivery, `%3A` URL-encoding, hex casing, `X-KPTV-*` diagnostic headers, and an optional Forwarder MAC Access Guard.
  - Manage named MAC profiles (`active` / `disabled` / `revoked`) with one-click switching.
- **Scenario Tester**: Run a full 5-step Stalker flow (`handshake` → `get_profile` → `get_genres` → `get_all_channels` → `create_link`) or individual endpoints through the forwarder with any simulated client MAC, and watch returned streams inline via **▶ Watch Stream Here**.
- **MAG Simulator**: Boot a simulated MAG box (`MAG254`/`MAG322`/`MAG420`/`MAG524`) through the forwarder, browse and search channels by genre with logos, and play live HLS (or `ffmpeg`-remuxed MPEG-TS) streams directly in the browser.
- **Cloudflare Tunnel**: Built-in setup guide inside **Servers & Routing → Forwarding Server** for exposing port `8796` on your own domain over HTTPS without opening router ports (while keeping the Management UI on `127.0.0.1:8798` private).
- **Live Traffic**: Real-time SSE request log inspecting client IP (`CF-Connecting-IP` / `X-Forwarded-For`), incoming MAC vs. forwarded MAC, upstream URL, redirect chain, headers, and response previews.
- **Presets & Config**: Save and apply named test presets. Settings persist locally to git-ignored `stalker-manager/manager-config.json`.

## Run tests

```bash
node --test stalker-manager/test/manager.test.mjs
```
