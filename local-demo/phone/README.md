# Temporary phone demo

The [hosted demo](https://relay-tv-tllobgne0.palemusic64.chatgpt.site/c/) is a separate three-channel test service with a fixed cutoff of December 28, 2026 at 04:40 UTC. The date is part of this release. Cloning or building the source does not extend the service. See [TV setup](../TV.md) for scope, test evidence and limitations.

## Reproduce the deployment file

From the KPTV root, use Node.js 24. The builder uses the 15 mobile transport stream chunks and 3 posters in [assets](assets/). These are 768 × 432 video adaptations of the original [720p clips](../../browser-prototype/demo/), with separate poster images. The [renderer](../../browser-prototype/tools/render_demo.py) is optional.

```powershell
node local-demo/phone/bundle.mjs
Get-FileHash -Algorithm SHA256 -LiteralPath local-demo/phone/dist/index.mjs
node --test local-demo/test/phone.test.mjs
```

The original Worker entry file is 2,702,448 bytes. Its SHA-256 digest is `52e9293b8cc1a66d97e0c0509837fef97542adadb890fac72af1136f12916ec3`.

The builder assembles [the server](site.mjs), [the live playlist generator](../live.mjs), [setup page](page.html), [styles](site.css), [clipboard action](copy.js), the Relay icon and local media into one standalone ES module. It writes an ignored output file. It never connects to the hosting account or changes a deployment. The original hosting checkout and its Git history are separate.

The hosted runtime supplies `DEMO_REGISTRATION_HASH` and `MEDIA_NONCE`. Their values are deliberately absent. The test creates temporary values in memory, checks access to the synthetic catalogue, reads media from the embedded clips and verifies expiry using a simulated clock. A successful local test does not demonstrate compatibility with a particular iSTB release.
