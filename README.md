# KPTV

KPTV is a small IPTV test project with three original, silent channels. Alpine Dusk, Ocean Drift and Polar Night each loop a ten-second animation. The player and forwarding checks run locally with the included clips, without a subscription or a provider connection.

![KPTV channel selection screen showing all three original sample channels](local-demo/mag-home.png)

## Start on Windows

Install Node.js 24 with npm. Double-click **Start Relay.cmd** for the browser player or **Start Local Demo.cmd** for the forwarding dashboard. Each launcher installs missing dependencies from the lockfile on first use. Keep its terminal open while watching. Press Ctrl+C in that terminal to stop it.

For a manual start from the repository root, run the install once and start each desired service in its own terminal.

```powershell
npm.cmd --prefix browser-prototype ci --ignore-scripts
npm.cmd --prefix browser-prototype start
```

```powershell
node local-demo/server.mjs
```

| Component | Where to open it | What to expect |
| --- | --- | --- |
| [Browser player](browser-prototype/README.md) | [Player on port 8793](http://127.0.0.1:8793/) | Watch the demos, switch channels, search and save favorites. |
| [Forwarding dashboard](local-demo/README.md) | [Checks on port 8794](http://127.0.0.1:8794/) | Compare the 27 fixed examples, review individual hashes and download a report. |
| [Mock catalogue](local-demo/catalog.mjs) | [Catalogue on port 8795](http://127.0.0.1:8795/sample/channels) | Direct reference responses from a local worker. |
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
node local-demo/test/viewer.mjs
node local-demo/test/mag-viewer.mjs
node local-demo/phone/bundle.mjs
```

[Browser screenshot](browser-prototype/viewer.png) · [Desktop test dashboard](local-demo/desktop-check.png) · [Mobile dashboard](local-demo/mobile-check.png) · [Phone setup](local-demo/phone/preview.png)

## What stays local

The repository excludes provider preferences, device addresses, credentials, private keys, runtime data and deployment account metadata. The phone demo's release URL and expiry are documented. Its registration and media secrets remain separate. No provider sign-in, MAC substitution or live security assessment is part of this project.
