// One time-limited catalogue, no user storage, network destinations or proxy.
const ORIGIN = '__SITE_ORIGIN__';
const start = Date.parse('2026-12-27T04:28:00Z');
const expiry = Date.parse('2026-12-28T04:40:00Z');
const shows = [['ridge','Alpine Dusk'],['tide','Ocean Drift'],['orbit','Polar Night']];
const defaults = {'Cache-Control':'no-store, private','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const response = (value,type='text/plain; charset=utf-8',status=200,extra={}) =>
  new Response(value,{status,headers:{...defaults,'Content-Type':type,...extra}});
const api = (value,status=200) => response(JSON.stringify({js:value}),'application/json; charset=utf-8',status);
const denied = () => api({status:2,error:'No demo registration'},403);

async function sha(value) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte=>byte.toString(16).padStart(2,'0')).join('');
}

// Only the new locally administered test identifier can enroll. The application
// never persists submitted values or echoes them to a caller.
async function registered(request,params,env) {
  const field=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('mac='));
  let id;
  try { id=decodeURIComponent(field ? field.slice(4) : params.get('mac')||'').toUpperCase(); }
  catch { return false; }
  if(!/^02(?::[0-9A-F]{2}){5}$/.test(id)) return false;
  return (await sha(id))===env.DEMO_REGISTRATION_HASH;
}

function loadFile(request,file,type) {
  const raw=atob(files[file]);
  const bytes=new Uint8Array(raw.length);
  for(let i=0;i<bytes.length;i++) bytes[i]=raw.charCodeAt(i);
  const headers={'Accept-Ranges':'bytes','Content-Length':String(bytes.length)};
  const range=request.headers.get('range');
  if (!range) return response(request.method==='HEAD'?null:bytes,type,200,headers);
  const m=/^bytes=(\d+)-(\d*)$/.exec(range);
  const from=Number(m?.[1]),to=Math.min(m?.[2]?Number(m[2]):bytes.length-1,bytes.length-1);
  if(!m||from>to) return response(null,type,416,{'Content-Range':'bytes */'+bytes.length});
  headers['Content-Range']='bytes '+from+'-'+to+'/'+bytes.length;
  headers['Content-Length']=String(to-from+1);
  return response(request.method==='HEAD'?null:bytes.subarray(from,to+1),type,206,headers);
}

function sampleMenu(base) {
  return shows.map(([slug,name],i)=>{
    const id=String(i+1);
    const cmd='ffmpeg '+base+'/'+slug+'/index.m3u8';
    return {id,number:id,name,cmd,logo:ORIGIN+'/art/'+slug+'.jpg',tv_genre_id:'1',
      tv_genre_name:'Relay',status:1,censored:0,archive:0,tv_archive:0,hd:0,
      lock:0,locked:0,fav:0,enable_tv_archive:0,enable_wowza_load_balancing:0,
      use_http_tmp_link:0,use_load_balancing:0,xmltv_id:slug,
      cmds:[{id,ch_id:id,url:cmd,status:'1',priority:'0',use_http_tmp_link:'0',use_load_balancing:'0'}]};
  });
}

async function catalog(request,url,env,base) {
  let params=url.searchParams;
  if(request.method==='POST'){
    if(Number(request.headers.get('content-length'))>8192) return response(null,undefined,413);
    const fields=new URLSearchParams(await request.text());
    for(const [k,v] of fields) if(!params.has(k)) params.set(k,v);
  }
  if(!(await registered(request,params,env))) return denied();
  const action=params.get('action');
  const type=params.get('type');
  const items=sampleMenu(base);
  const until=Math.floor(expiry/1000);
  if(type==='stb'){
    switch(action){
      case 'handshake': return api({token:crypto.randomUUID().replaceAll('-',''),random:crypto.randomUUID().replaceAll('-','')});
      case 'get_profile': return api({id:'1',status:0,block_msg:'',name:'Relay Demo',fname:'Relay Demo',login:'',
        tariff_plan_id:1,tariff_plan:'Demo',default_lang:'en',locale:'en_US',timezone:'UTC',
        expire_billing_date:new Date(expiry).toISOString(),end_date:String(until),parent_password:'',settings_password:'',
        storages:[],watchdog_timeout:60,allowed_stb_types:['MAG254'],show_channel_logo:1,playback_limit:0});
      case 'get_modules': return api({all_modules:['tv'],enabled_modules:['tv'],disabled_modules:[],restricted_modules:[]});
      case 'get_localization': return api({});
      default:return api(true);
    }
  }
  if(type==='account_info') return api({id:1,name:'Relay Demo',fname:'Relay Demo',status:'Active',phone:'',end_date:String(until),tariff_plan:'Demo',account:'Demo',balance:0});
  if(type==='watchdog') return api({count:0});
  if(type!=='itv') return api([]);
  if(action==='get_genres') return api([{id:'1',title:'Relay',alias:'relay',number:1,censored:0}]);
  if(action==='get_all_channels'||action==='get_ordered_list'){
    const data=Number(params.get('p'))>1?[]:items;
    return api({total_items:3,max_page_items:3,cur_page:1,selected_item:0,data});
  }
  if(action==='create_link') {
    const cmd=params.get('cmd')||'';
    const item=items.find(i=>cmd===i.cmd || cmd===i.cmd.slice(7));
    if(!item) return api(null,404);
    return api({id:item.id,ch_id:item.id,cmd:item.cmd,streamer_id:0,link_id:item.id,error:''});
  }
  if(action==='get_short_epg') return api({data:[]});
  return api([]);
}

export default {
  async fetch(request,env) {
    const now=Date.now();
    if(now>=expiry) return response('The Relay demo has ended.',undefined,410);
    if(now<start||!env.MEDIA_NONCE||!env.DEMO_REGISTRATION_HASH) return response('Demo unavailable.',undefined,503);
    if(!['GET','HEAD','POST'].includes(request.method)) return response(null,undefined,405);
    const url=new URL(request.url), path=url.pathname;
    const prefix='/clip/'+(await sha(env.MEDIA_NONCE+':relay:'+expiry)).slice(0,36);
    if(/^\/(?:stalker_portal\/)?(?:c\/)?(?:portal\.php|server\/load\.php|load\.php|middleware\.php)$/.test(path) ||
        (url.searchParams.has('action') && ['/', '/c/', '/stalker_portal/c/'].includes(path))){
      return catalog(request,url,env,ORIGIN+prefix);
    }
    if(request.method==='POST') return response(null,undefined,405);
    if(['/','/c','/c/','/stalker_portal/','/stalker_portal/c/'].includes(path)) {
      return response(page,'text/html; charset=utf-8',200,{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
    }
    if(path==='/style.css') return response(css,'text/css; charset=utf-8');
    if(path==='/copy.js') return response(copyScript,'text/javascript; charset=utf-8');
    if(path==='/mark.svg') return response(mark,'image/svg+xml');
    if(path==='/robots.txt') return response('User-agent: *\nDisallow: /\n');
    const poster=/^\/art\/(ridge|tide|orbit)\.jpg$/.exec(path);
    if(poster) return loadFile(request,poster[1]+'/poster.jpg','image/jpeg');
    if(!path.startsWith(prefix+'/')) return response('Unknown demo page.',undefined,404);
    const file=path.slice(prefix.length+1);
    if(/^((?:ridge|tide|orbit))\/index\.m3u8$/.test(file)) {
      const id=file.split('/')[0];
      const out=livePlaylist(id,now-start).replaceAll('/sample/'+id+'/','');
      return response(out,'application/vnd.apple.mpegurl');
    }
    if(/^(?:ridge|tide|orbit)\/part0[0-4]\.ts$/.test(file)) return loadFile(request,file,'video/mp2t');
    return response(null,undefined,404);
  },
};
