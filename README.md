# KPTV

KPTV is a small IPTV test project with three original, silent channels. Alpine Dusk, Ocean Drift and Polar Night each loop a ten-second animation. The player and forwarding checks run locally with the included clips, without a subscription or a provider connection.

![KPTV channel selection screen showing all three original sample channels](local-demo/mag-home.png)

## Watch through the forwarder

Open **[Watch KPTV](http://127.0.0.1:8794/watch)** on the PC running the demo. Click a channel, or press **1**, **2** or **3**. Use **Esc** to return to the menu. The [forwarding dashboard](http://127.0.0.1:8794/) includes a **Watch TV** link and a report for all 27 comparison cases.

On Windows, install Node.js 24 with npm and double-click **Start Local Demo.cmd**. It installs missing dependencies on first use and starts both services. Keep the terminal open while watching. Ctrl+C stops both services. For a manual start from the repository root, run these commands.

```powershell
npm.cmd --prefix browser-prototype ci --ignore-scripts
node local-demo/server.mjs
```

The browser talks only to the forwarder on port 8794. It gets the channel list, posters and video segments from the mock IPTV worker through a private message channel. The player generates a rolling playlist for each channel. Port 8795 is reserved for the automated comparison. Ordinary requests to the direct catalogue return 404. No playlist import or account is needed.

## Other components

| Component | How to use it | What to expect |
| --- | --- | --- |
| [Stalker / Ministra Manager](stalker-manager/README.md) | **Start Manager.cmd** or `node stalker-manager/server.mjs` (`http://127.0.0.1:8798/`) | Manage source server, forwarding server, MAC policies/profiles, test scenarios, and live traffic. |
| [Forwarding checks](local-demo/README.md) | [Open dashboard](http://127.0.0.1:8794/) | Compare sample responses, review hashes and download a report. |
| [Browser prototype](browser-prototype/README.md) | **Start Relay.cmd** starts a separate app on port 8793. | Experiment with playlists, search and favorites. It runs independently of the forwarding demo. |
| [MAG TV menu](local-demo/TV.md) | Optional LAN mode on port 8796 | Use the remote to select live loops on a compatible box. Disabled by default. |
| [Phone demo](local-demo/phone/README.md) | [Time-limited setup page](https://relay-tv-tllobgne0.palemusic64.chatgpt.site/c/) | Separate read-only service with one synthetic registration. Scheduled expiry is December 28, 2026 at 04:40 UTC. |
| [Device authorization example](device-guard/README.md) | Standalone library | Enforce server-controlled device registration with mutual TLS. |

## Evidence and limits

The [saved comparison](local-demo/results.json) records 27 matching samples and 8,746,115 matching HTTP response bytes. The [comparison notes](local-demo/README.md#what-the-results-mean) explain which request fields are checked. The forwarding demo exchanges only predefined samples with a private worker. It has no selectable upstream server.

The [TV setup notes](local-demo/TV.md) cover the iPhone demo and physical box setup. Hosted streams were decoded using FFmpeg. The MAG remote was simulated. Physical MAG254 and iPhone app compatibility remain unverified. The [research report](PORTAL-RESEARCH.md) covers Stalker and Ministra architecture, the Windows player source review and operator-supported options.

### Run the checks

Use Chrome for browser tests, Python with `cryptography` for device tests, and FFprobe for segment timing. The existing clips require no rendering. Run these commands from the project root after installing the npm dependencies.

```powershell
node --test browser-prototype/test/*.test.mjs local-demo/test/*.test.mjs device-guard/test/*.test.mjs
npm.cmd --prefix browser-prototype run test:browser
node local-demo/test/watch.mjs
node local-demo/test/viewer.mjs
node local-demo/test/mag-viewer.mjs
node local-demo/phone/bundle.mjs
```

To check the running instance, use `node local-demo/test/watch.mjs --running`. It verifies all three channels in Chrome and fails if the player requests any other origin.

[Browser screenshot](browser-prototype/viewer.png) · [Desktop test dashboard](local-demo/desktop-check.png) · [Mobile dashboard](local-demo/mobile-check.png) · [Phone setup](local-demo/phone/preview.png)

## What stays local

The repository excludes provider preferences, device addresses, credentials, private keys, runtime data and deployment account metadata. The phone demo's release URL and expiry are documented. Its registration and media secrets remain separate. No provider sign-in, MAC substitution or live security assessment is part of this project.
