# Local TV forwarding demo

[Open the comparison page](http://127.0.0.1:8794/) on this PC. Use **Run again** for a fresh comparison. Expand any row for its sample path, byte counts and SHA-256 values. **JSON report** downloads the latest run. The video selector plays three original, silent HLS test clips.

## What is running

| Service | Local address | Function |
| --- | --- | --- |
| Forwarding service | [127.0.0.1 on port 8794](http://127.0.0.1:8794/sample/channels) | Accepts the fixed sample requests and sends their application fields to the local worker. |
| Mock catalogue | [127.0.0.1 on port 8795](http://127.0.0.1:8795/sample/channels) | Exposes the same sample responses directly, providing an independent HTTP comparison path. |

Both services run in one Node process, on different threads. Their only internal connection is a private message channel. Neither accepts a destination setting. The direct HTTP listener provides the baseline, and the forwarding service exchanges messages with the worker in memory. The mock represents TV functions such as channel selection and guide data. See [TV setup](TV.md) for the optional LAN player and the separate phone service.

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
```

The first command updates results.json. The second runs the fixture, forwarding, media and phone tests. The third uses installed Chrome and Playwright to check all three streams, report controls, download, and mobile layout. It blocks and counts any outside requests. The [desktop preview](desktop-check.png) and [mobile preview](mobile-check.png) show the local interface.
