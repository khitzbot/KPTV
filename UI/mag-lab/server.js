"use strict";
// Local fixture only. No external connections, middleware or subscriber data.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".ico": "image/x-icon"
};

// Remux on demand so timestamps remain continuous across source loops.
const feeds = new Map();
function feed(id) {
  if (!feeds.has(id)) {
    const dir = fs.mkdtempSync(
      path.join(require("node:os").tmpdir(), "mag-feed-")
    );
    const child = require("node:child_process").spawn(
      "ffmpeg",
      [
        "-nostdin",
        "-loglevel",
        "error",
        "-re",
        "-readrate_initial_burst",
        "7",
        "-stream_loop",
        "-1",
        "-i",
        path.join(__dirname, "media", id + ".mp4"),
        "-c",
        "copy",
        "-f",
        "hls",
        "-hls_time",
        "2",
        "-hls_list_size",
        "6",
        "-hls_flags",
        "delete_segments+temp_file",
        "-hls_segment_filename",
        id + "-%d.ts",
        id + ".m3u8"
      ],
      { cwd: dir, windowsHide: true, stdio: ["ignore", "ignore", "inherit"] }
    );
    const state = { child, dir };
    feeds.set(id, state);
    child.on("error", (err) =>
      console.warn("Live HLS requires FFmpeg:", err.message)
    );
    child.on("close", () => {
      clearTimeout(state.timer);
      if (feeds.get(id) === state) feeds.delete(id);
      fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }, (err) => {
        if (err) console.warn(err.message);
      });
    });
  }
  const state = feeds.get(id);
  clearTimeout(state.timer);
  state.timer = setTimeout(() => state.child.kill(), 30000);
  return state;
}
function stopFeeds() {
  for (const { child } of feeds.values()) child.kill();
}
process.on("exit", stopFeeds);
if (require.main === module) {
  process.on("SIGINT", () => process.exit());
  process.on("SIGTERM", () => process.exit());
}

function createLabServer(port, handle) {
  const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    const finish = (status, message) => {
      res.writeHead(status);
      res.end(message);
    };
    res.setHeader("Cache-Control", "no-store");

    const listenPort = req.socket.localPort;
    if (!["127.0.0.1:" + listenPort, "localhost:" + listenPort].includes(req.headers.host))
      return finish(403);
    let url;
    try {
      url = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
      return finish(400);
    }
    if (handle) {
      try {
        if (await handle(req, res, url)) return;
      } catch (error) {
        if (!res.headersSent) res.writeHead(500);
        res.end("Server error");
        return;
      }
    }
    if (!["GET", "HEAD"].includes(req.method)) return finish(405);
    const live = /^\/live\/([1-4])(?:\.m3u8|-\d+\.ts)$/.exec(url);
    if (live) {
      const state = feed(live[1]);
      const file = path.join(state.dir, path.basename(url));
      const isList = url.endsWith(".m3u8");
      res.setHeader("Content-Type", types[path.extname(url)]);
      const deliver = (attempts) =>
        fs.readFile(file, (err, data) => {
          if (res.destroyed) return;
          if (!err && (!isList || data.toString().split("#EXTINF").length > 3))
            return finish(200, data);
          if (!isList) return finish(404);
          if (!attempts || feeds.get(live[1]) !== state) return finish(503);
          setTimeout(() => deliver(attempts - 1), 100);
        });
      return deliver(100);
    }
    if (url === "/") url = "/index.html";
    const type = types[path.extname(url).toLowerCase()];
    if (
      !type ||
      !/^\/[a-z0-9_ .\/-]+$/i.test(url) ||
      url.includes("/.") ||
      url === "/server.js"
    )
      return finish(404);
    const file = path.join(__dirname, url);
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) return finish(404);
      let start = 0,
        end = stat.size - 1;
      const range = req.headers.range;
      res.setHeader("Content-Type", type);
      res.setHeader("Accept-Ranges", "bytes");
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (m) {
          start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
          if (m[1] && m[2]) end = Math.min(end, Number(m[2]));
        }
        if (!m || start > end) {
          res.setHeader("Content-Range", "bytes */" + stat.size);
          return finish(416);
        }
        res.setHeader(
          "Content-Range",
          "bytes " + start + "-" + end + "/" + stat.size
        );
        res.statusCode = 206;
      }
      res.setHeader("Content-Length", end - start + 1);
      if (req.method === "HEAD" || !stat.size) return res.end();
      const stream = fs.createReadStream(file, { start, end });
      res.on("close", () => stream.destroy());
      stream.on("error", () => res.destroy()).pipe(res);
    });
  });
  server.on("close", stopFeeds);
  return server;
}
module.exports = { createLabServer };
if (require.main === module) {
  createLabServer(8754).listen(8754, "127.0.0.1", () =>
    console.log("MAG lab on http://127.0.0.1:8754/")
  );
}
