"use strict";

// Media for the fixed three-channel, loopback-only mock. This is deliberately
// independent of any real portal or its viewer/session handling.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const parts = ["part00.ts", "part01.ts", "part02.ts", "part03.ts", "part04.ts"];
const routePattern = /^\/(?:art\/(ridge|tide|orbit)\.jpg|stream\/(ridge|tide|orbit)\/(index\.m3u8|part0[0-4]\.ts|demo\.mp4))$/;

async function movie(folder) {
  try {
    return await fs.readFile(path.join(folder, "demo.mp4"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // Read only these five fixed local files. No upstream command strings or
  // playlist contents are passed to FFmpeg. Keep one short clip per channel.
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kptv-loop-"));
  const target = path.join(tmp, "loop.mp4");
  try {
    await run("ffmpeg", [
      "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file,concat",
      "-i", "concat:" + parts.join("|"), "-c", "copy", "-movflags", "+faststart", target
    ], { cwd: folder, windowsHide: true, timeout: 12000 });
    return await fs.readFile(target);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function validPlaylist(bytes, slug) {
  const lines = bytes.toString("utf8").split(/\r?\n/);
  const segment = new RegExp("^/stream/" + slug + "/part0[0-4]\\.ts(?:\\?v=\\d+)?$");
  // Only the simple, media-only format emitted by local-demo/live.mjs.
  return lines[0] === "#EXTM3U" && lines.some(line => segment.test(line)) &&
    lines.every(line => !line || segment.test(line) ||
      /^#(?:EXTM3U|EXTINF:[0-9.]+,|EXT-X-(?:(?:VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE):[0-9]+|DISCONTINUITY|INDEPENDENT-SEGMENTS|ENDLIST))$/.test(line));
}

function sendMedia(req, res, type, bytes) {
  const size = bytes.length;
  res.setHeader("Content-Type", type);
  if (type === "video/mp4" || type === "video/mp2t") {
    res.setHeader("Accept-Ranges", "bytes");
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      let first = 0, last = size - 1;
      if (match && match[1]) {
        first = Number(match[1]);
        if (match[2]) last = Math.min(last, Number(match[2]));
      } else if (match) first = Math.max(0, size - Number(match[2]));
      if (!match || first > last) {
        res.writeHead(416, { "Content-Range": "bytes */" + size });
        res.end();
        return;
      }
      res.statusCode = 206;
      res.setHeader("Content-Range", "bytes " + first + "-" + last + "/" + size);
      bytes = bytes.subarray(first, last + 1);
    }
  }
  res.setHeader("Content-Length", bytes.length);
  res.end(req.method === "HEAD" ? undefined : bytes);
}

// The five original TS segments reset their packet counters on wraparound.
// Repackage the local clip with a continuous clock for the browser player.
async function rolling(slug, bytes) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"kptv-live-"));
  const dispose=()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
  try {
    await fs.writeFile(path.join(dir,"source.mp4"),bytes);
    const child=require("node:child_process").spawn("ffmpeg",[
      "-nostdin","-loglevel","error","-re","-readrate_initial_burst","7",
      "-stream_loop","-1","-i","source.mp4","-c","copy","-f","hls",
      "-hls_time","2","-hls_list_size","6","-hls_flags","delete_segments+temp_file",
      "-hls_segment_filename","live-%d.ts","live.m3u8"
    ],{cwd:dir,windowsHide:true,stdio:["ignore","ignore","inherit"]});
    const state={dir,child,ended:false};
    child.on("error",()=>{state.ended=true;});
    child.once("close",()=>{state.ended=true;clearTimeout(state.timer);dispose();});
    return state;
  }catch(error){await dispose();throw error;}
}

function createMockMedia(origin, mediaRoot) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
      Number(origin.split(":").pop()) > 65535) throw new Error("Expected loopback mock origin");
  const clips = new Map();
  const workers = new Map();
  const root = path.resolve(mediaRoot);
  let closed = false;
  async function handle(req, res, route) {
    const dynamic=/^\/stream\/(ridge|tide|orbit)\/(live\.m3u8|live-\d+\.ts)$/.exec(route);
    const match = dynamic ? [route,null,dynamic[1],dynamic[2]] : routePattern.exec(route);
    if (!match) return false;
    res.setHeader("Cache-Control", "no-store");
    if (closed) {
      res.writeHead(503).end();
      return true;
    }
    if (!["GET", "HEAD"].includes(req.method)) {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return true;
    }
    const [, art, slug, file] = match;
    try {
      if (file === "demo.mp4" || dynamic) {
        if (!clips.has(slug)) {
          const pending = movie(path.join(root, slug));
          clips.set(slug, pending);
          pending.catch(() => clips.delete(slug));
        }
        const bytes=await clips.get(slug);
        if(!dynamic)sendMedia(req, res, "video/mp4",bytes);
        else {
          if(!workers.has(slug)){
            const work=rolling(slug,bytes);
            workers.set(slug,work);
            work.catch(()=>workers.delete(slug));
          }
          const state=await workers.get(slug);
          if(closed){state.child.kill();throw new Error("Mock closed");}
          if(state.ended){workers.delete(slug);throw new Error("Remux stopped");}
          clearTimeout(state.timer);
          state.timer=setTimeout(()=>{workers.delete(slug);state.child.kill();},30000);
          const playlist=file==="live.m3u8";
          for(let n=0;n<80;n++){
            if(res.destroyed||closed)return true;
            const data=await fs.readFile(path.join(state.dir,file)).catch(()=>null);
            if(data&&(!playlist||data.toString().split("#EXTINF").length>=4)){
              sendMedia(req,res,playlist?"application/vnd.apple.mpegurl":"video/mp2t",data);
              return true;
            }
            if(!playlist){res.writeHead(404).end();return true;}
            if(state.ended)break;
            await new Promise(resolve=>setTimeout(resolve,75));
          }
          throw new Error("Mock stream unavailable");
        }
      } else {
        // Ignore the synthetic segment sequence query; each TS file is immutable.
        const response = await fetch(origin + route, {
          redirect: "error", signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) {
          await response.body?.cancel();
          res.writeHead(response.status === 404 ? 404 : 502).end();
          return true;
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const playlist = file === "index.m3u8";
        if (playlist && !validPlaylist(bytes, slug)) throw new Error("Unexpected mock playlist");
        sendMedia(req, res, art ? "image/jpeg" :
          playlist ? "application/vnd.apple.mpegurl" : "video/mp2t", bytes);
      }
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.name === "TimeoutError" ? 504 : 502);
      res.end();
    }
    return true;
  }
  function close() {
    closed = true;
    for(const work of workers.values())work.then(state=>{clearTimeout(state.timer);state.child.kill();},()=>{});
    workers.clear();
    clips.clear();
  }
  return { handle, close };
}
module.exports = { createMockMedia };
