"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const fs = require("node:fs/promises");
const { existsSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { createMockMedia } = require("./mock-media");

async function serve(t, handler) {
  const s = createServer(handler);
  s.listen(0,"127.0.0.1");
  await once(s,"listening");
  t.after(()=>{s.close();s.closeAllConnections();});
  return "http://127.0.0.1:" + s.address().port;
}

async function mount(t, upstream, root) {
  const media=createMockMedia(upstream,root);
  t.after(()=>media.close());
  const base=await serve(t,async (req,res)=>{
    if(!await media.handle(req,res,req.url.split("?")[0]))res.writeHead(404).end();
  });
  return (route,opts)=>fetch(base+route,opts);
}

test("mock media only permits named paths, rejects redirects, supports byte ranges",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"mock-media-test-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,"ridge"));
  await fs.writeFile(path.join(root,"ridge","demo.mp4"),"0123456789");
  assert.throws(()=>createMockMedia("http://localhost:8797",root),/loopback/);
  const requests=[];
  const origin=await serve(t,(req,res)=>{
    requests.push(req.url);
    if(req.url==="/art/orbit.jpg")return res.writeHead(302,{Location:"/art/ridge.jpg"}).end();
    if(req.url.endsWith(".m3u8"))return res.end("#EXTM3U\n/stream/ridge/part00.ts\n");
    res.end("data");
  });
  const get=await mount(t,origin,root);
  assert.equal((await get("/stream/ridge/part05.ts")).status,404);
  assert.equal((await get("/art/ridge.jpg",{method:"POST"})).status,405);
  assert.equal((await get("/art/orbit.jpg")).status,502);
  assert.equal((await get("/stream/tide/index.m3u8")).status,502);
  assert.equal((await get("/stream/ridge/index.m3u8")).status,200);
  assert.deepEqual(requests,["/art/orbit.jpg","/stream/tide/index.m3u8","/stream/ridge/index.m3u8"]);
  const route="/stream/ridge/demo.mp4";
  const part=await get(route,{headers:{range:"bytes=1-3"}});
  assert.equal(part.status,206);
  assert.equal(part.headers.get("content-range"),"bytes 1-3/10");
  assert.equal(await part.text(),"123");
  assert.equal(await (await get(route,{headers:{range:"bytes=-2"}})).text(),"89");
  assert.equal((await get(route,{headers:{range:"bytes=12-"}})).status,416);
  assert.equal((await get(route,{method:"HEAD"})).headers.get("content-length"),"10");
});

const project=path.resolve(process.env.KPTV_MOCK_ROOT || path.join(__dirname,"../.."));
const modulePath=path.join(project,"stalker-manager/mock-stalker.mjs");
test("real local synthetic mock has JPEG, rolling HLS, TS, and remuxed MP4 for each slug",
  {skip:!existsSync(modulePath)},async t=>{
    const {createMockStalkerController}=await import(pathToFileURL(modulePath).href);
    const controller=createMockStalkerController(()=>({mockSource:{host:"127.0.0.1",port:0}}));
    const {origin}=await controller.start();
    t.after(()=>controller.stop());
    const get=await mount(t,origin,path.join(project,"browser-prototype/demo"));
    for(const slug of ["ridge","tide","orbit"]){
      const art=await get("/art/"+slug+".jpg");
      assert.equal(art.status,200);
      assert.equal(Buffer.from(await art.arrayBuffer()).readUInt16BE(0),0xffd8);
      const prefix="/stream/"+slug+"/";
      const playlist=await get(prefix+"index.m3u8");
      assert.equal(playlist.status,200);
      const lines=(await playlist.text()).split("\n").filter(x=>x.startsWith(prefix));
      assert.equal(lines.length,6);
      const segment=await get(lines[0]);
      assert.equal(Buffer.from(await segment.arrayBuffer())[0],0x47);
      const clip=await get(prefix+"demo.mp4",{headers:{range:"bytes=4-7"}});
      assert.equal(clip.status,206);
      assert.equal(await clip.text(),"ftyp");
    }
  });
