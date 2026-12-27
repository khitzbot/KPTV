# Local TV forwarding demo

[Watch TV through the forwarder](http://127.0.0.1:8794/watch) on the server PC. Use keys 1–3 to tune and Esc to return to the menu. No device registration is needed for these three local clips.

[Open the comparison page](http://127.0.0.1:8794/) on this PC. Use **Run again** for a fresh comparison. Expand any row for its sample path, byte counts and SHA-256 values. **JSON report** downloads the latest run. The video selector plays three original, silent HLS test clips.

## What is running

| Service | Local address | Function |
| --- | --- | --- |
| Forwarding service | [Watch on port 8794](http://127.0.0.1:8794/watch) | Accepts the fixed sample requests and sends their application fields to the local worker. |
| Mock catalogue | Loopback port 8795 | Only serves comparison requests with the matching test header. Ordinary playback requests return 404. |

Both services run in one Node process, on different threads. Their only internal connection is a private message channel. Neither accepts a destination setting. The direct HTTP listener provides the baseline, and the forwarding service exchanges messages with the worker in memory. The watch page and optional MAG player use the same forwarding function to read the channel list and media. Their rolling playlists use a sequence counter to distinguish repeated clips. Only the fixed clip name is used to retrieve a segment. These live playback requests are separate from the byte comparison below. The mock represents TV functions such as channel selection and guide data. See [TV setup](TV.md) for the optional LAN player and the separate phone service.

## What the results mean

- **27 samples** cover channel listing, a guide with repeated query keys and percent encoding, a whitespace-sensitive UTF-8 POST, HTTP 204, 302 and 404 cases, three playlists, three JPEGs and fifteen transport-stream chunks.
- **Requests** compare SHA-256 fingerprints at the test client, the forwarder and the mock. Each fingerprint covers the method, exact path and query, sample headers and unmodified body bytes. The test header is `X-Sample-Case`. The POST also carries Content-Type and Content-Length. Browser headers, Host, Connection, header casing and TCP packet boundaries are outside this comparison.
- **Responses** compare complete HTTP/1.1 byte sequences for direct and forwarded requests, including the status line, header ordering, separators and body. The two servers omit the changing Date header. Both bodies are also checked against the source fixture. The test client does not follow redirects, so the 302 and its Location header can be compared.
- **Cross-checks** include 54 simultaneous requests, two per sample, and a unit test confirming the comparison fails when a byte, request fingerprint or header differs. A matched 404 means the expected error was preserved.

The [saved JSON](results.json) is the command-line verification run. The browser keeps its most recent run in memory. Both use the same checks.

## Restart or verify

Double-click `Start Local Demo.cmd` in the parent folder to restart both services. Ctrl+C stops the process. The demo uses Node 24 and the bundled local video and browser libraries from the sibling browser-prototype directory. It neither reads provider preferences nor requires the other server to be running.

From the project root, run the following commands individually. The tests and offline check use temporary loopback ports and can run beside the demo.

```powershell
node local-demo/server.mjs --check
node --test local-demo/test/*.test.mjs
node local-demo/test/viewer.mjs
node local-demo/test/watch.mjs
```

The first command updates results.json. The second runs the fixture, forwarding, media and phone tests. The third uses installed Chrome and Playwright to check all three streams, report controls, download, and mobile layout. The fourth checks the watch page, verifies frame delivery on all three channels and fails if any browser request leaves the forwarder. Add `--running` to the fourth command to check the live instance on port 8794. The [desktop preview](desktop-check.png) and [mobile preview](mobile-check.png) show the local interface.
