import { createServer } from 'node:http';
import { MessageChannel, Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createCatalog } from './catalog.mjs';
import { compareAll } from './compare.mjs';
import { createTvPlayer, startMag } from './mag.mjs';
import { fingerprint, isLocal, keyOf, LOOPBACK, openLocal, readSample, rejectSample, sendReply } from './samples.mjs';

const assets=new Map([
  ['/', ['web/index.html','text/html; charset=utf-8']],
  ['/style.css', ['web/style.css','text/css']],
  ['/demo.js', ['web/demo.js','text/javascript']],
  ['/mark.svg', ['../browser-prototype/public/mark.svg','image/svg+xml']],
  ['/hls.js', ['../browser-prototype/node_modules/hls.js/dist/hls.min.js','text/javascript']],
  ['/font.woff2', ['../browser-prototype/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2','font/woff2']],
]);

async function forwardSample(worker,packet,receipts) {
  const input=fingerprint(packet);
  // One private reply port per request keeps concurrent responses separate.
  const {port1,port2}=new MessageChannel();
  try {
    const answer=once(port1,'message',{signal:AbortSignal.timeout(5000)});
    worker.postMessage({packet,port:port2},[port2]);
    const [{received,reply,sent,rejected}]=await answer;
    if (rejected) throw new Error('Unknown sample.');
    const id=packet.headers['x-sample-case'];
    if (id) receipts.set(id,{input,received,sent,output:fingerprint(reply)});
    return reply;
  } finally {port1.close();}
}

export async function startDemo({port=8794,referencePort=8795,mag=null}={}) {
  const catalog=await createCatalog();
  const index=new Map(catalog.map(item=>[keyOf(item),item]));
  const receipts=new Map();
  const worker=new Worker(new URL('./mock.mjs',import.meta.url),{workerData:{port:referencePort}});
  let frontPort,mockPort,report,pending,tv,servePlayer;
  const verify=()=>{
    if (!pending) pending=compareAll({catalog,frontPort,mockPort,receipts})
      .then(result=>report=result).finally(()=>pending=null);
    return pending;
  };
  const front=createServer(async (req,res)=>{
    try {
      if (!isLocal(req)) return rejectSample(res);
      // Live playlists repeat the same five segments. Strip only their sequence
      // counter before forwarding a fixed segment. Never treat it as a target.
      const livePart=/^(\/sample\/(?:ridge|tide|orbit)\/part0[0-4]\.ts)\?v=\d+$/.exec(req.url);
      if (livePart) {
        if (!['GET','HEAD'].includes(req.method) || req.headers.cookie || req.headers.authorization)
          return rejectSample(res);
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Cross-Origin-Resource-Policy','same-origin');
        res.setHeader('X-Content-Type-Options','nosniff');
        return await servePlayer(req,res,livePart[1]);
      }
      if (req.url.startsWith('/sample/')) {
        const packet=await readSample(req,index);
        if (!packet) return rejectSample(res);
        return sendReply(res,await forwardSample(worker,packet,receipts));
      }
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Security-Policy',"default-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      res.setHeader('X-Content-Type-Options','nosniff');
      if (req.method==='GET' || req.method==='HEAD') {
        if (req.url==='/watch' || req.url==='/watch/') return await servePlayer(req,res,'/');
        if (req.url==='/tv.js' || req.url==='/tv.css' || req.url.startsWith('/live/'))
          return await servePlayer(req,res,req.url);
      }
      if (req.method==='GET' && assets.has(req.url)) {
        const [name,type]=assets.get(req.url);
        const content=await readFile(new URL(name,import.meta.url));
        return res.writeHead(200,{'Content-Type':type}).end(content);
      }
      if (req.method==='GET' && req.url==='/report.json') {
        return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(report ?? await verify(),null,2));
      }
      if (req.method==='GET' && req.url==='/mag.json') {
        return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(
          tv ? {url:tv.origin+'/',stats:tv.stats} : null));
      }
      if (req.method==='POST' && req.url==='/run' && req.headers.origin==='http://'+req.headers.host &&
          req.headers['x-demo-run']==='verify') {
        return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(await verify()));
      }
      rejectSample(res);
    } catch {
      if (!res.headersSent) res.writeHead(500).end('Local demo unavailable.');
      else res.destroy();
    }
  });
  const close=async ()=>{
    tv?.close();
    if(front.listening) {front.close();front.closeAllConnections();}
    await worker.terminate();
  };
  try {
    [{port:mockPort}]=await once(worker,'message');
    worker.on('error',()=>{ tv?.close();front.close();front.closeAllConnections(); });
    // Both players read the same three channels through the same forwarder.
    servePlayer=await createTvPlayer(path=>{
      const sample=index.get('GET '+path);
      if(!sample || sample.request.length) throw new Error('Unknown demo sample.');
      return forwardSample(worker,{method:'GET',path:sample.path,headers:{},body:sample.request},receipts);
    });
    frontPort=await openLocal(front,port);
    await verify();
    if (mag) tv=await startMag(mag,servePlayer);
    return {
      url:'http://'+LOOPBACK+':'+frontPort,
      reference:'http://'+LOOPBACK+':'+mockPort,
      tv,
      get report(){return report;},verify,close,
    };
  } catch(e) {await close();throw e;}
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const check=process.argv.includes('--check');
  let mag=null;
  if(process.argv.includes('--mag')) {
    const config=await readFile(new URL('mag-config.json',import.meta.url),'utf8').catch(error=>{
      if(error.code!=='ENOENT') throw error;
      return readFile(new URL('mag-config.example.json',import.meta.url),'utf8');
    });
    mag=JSON.parse(config);
  }
  const app=await startDemo(check?{port:0,referencePort:0}:{mag});
  const r=app.report;
  console.log(r.passed+'/'+r.total+' cases matched. '+r.responseBodyBytes+' response body bytes, '+r.responseWireBytes+' HTTP response bytes.');
  if (r.passed!==r.total) {
    console.error('Differences:',r.cases.filter(c=>!c.passed).map(c=>c.id));
    process.exitCode=1;
  }
  if(check){
    try {await writeFile(new URL('results.json',import.meta.url),JSON.stringify(r,null,2)+'\n');}
    finally {await app.close();}
  } else {
    if(app.tv) console.log('MAG portal  '+app.tv.origin+'/');
    console.log('Watch KPTV through the forwarder  '+app.url+'/watch\nForwarding checks  '+app.url+'/\nPress Ctrl+C to stop both services.');
  }
}
