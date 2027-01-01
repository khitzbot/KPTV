# KPTV TV portal

The black hybrid interface includes Home, a traditional Live TV guide, categories, recent channels, favourites, movie details, series, resume playback and settings. Ratings appear when supplied by the catalogue. The UI does not fetch ratings from third parties.

**Start here for private integration** — [Integration guide](INTEGRATION.md) · [Adapter](integration/adapter.js) · [Mount helper](integration/mount.mjs) · [Executable examples](backend/adapter.test.js)

The optional Node adapter serves the static portal and implements the browser contract. Pass in the existing verified request context and four authorised data operations. It reuses the SQLite store from `backend/store.js` and ships with ad slots disabled.

## Run a local preview

Use Node.js 24 and FFmpeg on PATH. From the repository root run the following command.

```sh
node UI/backend/manager-lab.js
```

Open [the local portal](http://127.0.0.1:8756/stalker_portal/c/). Use arrows, Enter, Escape, F for favourite and number keys for channels. Stop with Ctrl+C. This starts an isolated instance of the repository's synthetic broadcaster. It does not start the gateway or read its device configuration. The lab stores its own SQLite data under `UI/backend/data/`.

For a second, self-contained demo with twelve channels, run `node UI/backend/server.js` and open [port 8755](http://127.0.0.1:8755/). Leave `KPTV_GATEWAY_URL` unset for the bundled fixture. Only the lab servers enable the Basic and Full demo profiles.

## Connect the verified gateway

1. Serve **only the contents of `UI/portal/`** as static files at a directory URL such as `/stalker_portal/c/` on the portal origin. Use `index.html` as the directory index. Preserve the trailing slash for relative scripts, styles and access recovery. If a device requests `index.php`, map that path to the same HTML. No bundler or npm install is needed.
2. Implement the [browser API contract](CONTRACT.md) on the same origin. The browser uses `/api/v1/me/` and sends same-origin requests. The gateway must resolve the verified box and permissions. It must also protect state changes and enforce access at media delivery. No demo identity is selected by the static portal.
3. Return JSON for API requests. On 401 or 403 the UI stops playback and leaves the current document. Retry returns to the portal directory. Use 404 for an unavailable title. The UI relies on the gateway to signal access loss and cannot revoke an existing stream by itself.
4. Keep `UI/backend/` and `UI/mag-lab/` private. The lab servers, fixtures and tests are for local use only. Never publish the whole UI folder as a web root. The standalone portal has no dependency on these directories.

This folder does not install routes or modify existing gateway code. The unpublished verification implementation still needs a contract check. The current player uses HTML video with browser-supported HLS or MP4. Native MAG player integration, firmware compatibility, large-catalogue performance and real device approval must be verified separately.

## Verify changes

Run from the repository root. Browser tests require Python 3.10+, Playwright for Python and its Chromium installation. FFmpeg is used to check media.

```sh
node --test UI/backend/*.test.js
python UI/backend/test_portal.py
python UI/backend/test_manager_lab.py
python UI/backend/integration.py --hls
```

The static portal test uses the JSON example in CONTRACT.md and intercepts browser requests locally. The manager test uses the repository mock. The integration suite uses synthetic profiles and disposable databases. None demonstrates live subscriber verification.
