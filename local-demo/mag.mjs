import {createServer} from 'node:http';
import {isIPv4} from 'node:net';
import {networkInterfaces} from 'node:os';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {livePlaylist} from './live.mjs';

const inet = address => address.split('.').reduce((v,n) => (v << 8) | Number(n),0);
function privateIP(ip) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(ip);
}
export function onNetwork(nic,peer) {
  if(nic.internal) return nic.address==='127.0.0.1' && peer===nic.address;
  if(!privateIP(nic.address) || !privateIP(peer)) return false;
  const mask=inet(nic.netmask);
  return (inet(peer)&mask)===(inet(nic.address)&mask);
}
function getAdapter(name) {
  if(name==='loopback') return {address:'127.0.0.1',internal:true};
  const addresses=(networkInterfaces()[name]||[]).filter(n=>n.family==='IPv4' && !n.internal && privateIP(n.address));
  if(addresses.length!==1) throw new Error('Select a network adapter with one private IPv4 address in mag-config.json.');
  return addresses[0];
}

function send(req,res,type,body,seekable=false) {
  let status=200;
  body=Buffer.isBuffer(body)?body:Buffer.from(body);
  if (seekable) {
    res.setHeader('Accept-Ranges','bytes');
    const range=req.headers.range;
    if (range) {
      const m=/^bytes=(\d*)-(\d*)$/.exec(range);
      const start=m?.[1]?Number(m[1]):Math.max(0,body.length-Number(m?.[2]));
      const end=m?.[1] && m[2]?Math.min(Number(m[2]),body.length-1):body.length-1;
      if(!m || (!m[1]&&!m[2]) || end<start || start>=body.length) {
        return res.writeHead(416,{'Content-Range':'bytes */'+body.length}).end();
      }
      status=206;
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+body.length);
      body=body.subarray(start,end+1);
    }
  }
  res.writeHead(status,{'Content-Type':type,'Content-Length':body.length});
  res.end(req.method==='HEAD'?undefined:body);
}

// Only the three fixed clips are exposed. The app constructs a new, anonymous
// fixture request by name. No request header, viewer data or URL goes upstream.
export async function createTvPlayer(readFixture) {
  const list=await readFixture('/sample/channels');
  const {channels}=JSON.parse(Buffer.from(list.body).toString('utf8'));
  const resources=new Set(),live=new Map();
  for(const c of channels) {
    if(!['ridge','tide','orbit'].includes(c.id)) throw new Error('Unexpected channel in demo.');
    live.set('/live/'+c.id+'.m3u8',c.id);
    resources.add(c.poster);
    resources.add(c.playlist);
    for(let i=0;i<5;i++) resources.add('/sample/'+c.id+'/part0'+i+'.ts');
  }
  const files=new Map([
    ['/', ['mag/index.html','text/html; charset=utf-8']],
    ['/tv.css',['mag/tv.css','text/css; charset=utf-8']],
    ['/tv.js',['mag/tv.js','text/javascript; charset=utf-8']],
    ['/mark.svg',['../browser-prototype/public/mark.svg','image/svg+xml']],
    ['/hls.js',['../browser-prototype/node_modules/hls.js/dist/hls.min.js','text/javascript']],
    ['/font.woff2',['../browser-prototype/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2','font/woff2']],
  ]);
  const started=performance.now();
  return async function servePlayer(req,res,path,count=()=>{}) {
    if(live.has(path)) {
      count('playlistLoads');
      return send(req,res,'application/vnd.apple.mpegurl',livePlaylist(live.get(path),performance.now()-started));
    }
    if(files.has(path) || path==='/index.html') {
      const [file,type]=files.get(path) || files.get('/');
      let bytes=await readFile(new URL(file,import.meta.url));
      if(file==='mag/index.html') count('portalViews');
      if(file==='mag/tv.js') bytes=bytes.toString('utf8').replace('/* MOCK_CHANNELS */[]',JSON.stringify(channels));
      return send(req,res,type,bytes);
    }
    if(resources.has(path)) {
      const sample=await readFixture(path);
      if(path.endsWith('.ts')) count('segments');
      return send(req,res,sample.headers['Content-Type'],sample.body,true);
    }
    res.writeHead(404).end();
  };
}

export async function startMag({adapter,port=8796,box=null}, servePlayer) {
  const nic=getAdapter(adapter);
  if(box && (!onNetwork(nic,box) || box===nic.address)) throw new Error('Choose a different box address on the selected subnet.');
  const stats={portalViews:0,playlistLoads:0,segments:0,lastActivity:null};
  let origin;
  const viewer=createServer({requestTimeout:10000,headersTimeout:8000},async(req,res)=>{
    try {
      const peer=req.socket.remoteAddress;
      if(!onNetwork(nic,peer) || (box && peer!==nic.address && peer!==box)) return res.writeHead(403).end();
      if(req.headers.host && req.headers.host!==nic.address+':'+viewer.address().port) return res.writeHead(400).end();
      if(req.method!=='GET' && req.method!=='HEAD') return res.writeHead(405,{Allow:'GET, HEAD'}).end();
      res.setHeader('Cache-Control','no-store, no-cache, must-revalidate');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; worker-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
      const path=req.url.split('?')[0];
      const count=what=>{
        if(peer===nic.address || req.method!=='GET') return;
        stats[what]++;
        stats.lastActivity=new Date().toISOString();
      };
      await servePlayer(req,res,path,count);
    } catch {
      if(res.headersSent) res.destroy();
      else res.writeHead(503).end('Local demo temporarily unavailable.');
    }
  });
  viewer.maxConnections=40;
  viewer.listen(port,nic.address);
  await once(viewer,'listening');
  origin='http://'+nic.address+':'+viewer.address().port;
  return {
    origin,stats,box,
    close(){viewer.close();viewer.closeAllConnections();},
  };
}
