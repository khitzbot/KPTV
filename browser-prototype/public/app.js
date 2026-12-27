'use strict';
const $ = id => document.getElementById(id);
const all = selector => document.querySelectorAll(selector);
const icons = {
  tv:'M4 5h16q2 0 2 2v12H2V7q0-2 2-2M8 22h8M9 2l3 3 3-3',
  layers:'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5M2 17l10 5 10-5',
  hdmi:'M2 7h20v6l-4 4H6l-4-4z M6 11h12',
  play:'M6 4l14 8-14 8z', pause:'M6 5h4v14H6zM14 5h4v14h-4z',
  sound:'M3 9h4l5-4v14l-5-4H3z M16 8q4 4 0 8 M19 5q7 7 0 14',
  mute:'M3 9h4l5-4v14l-5-4H3zM16 9l6 6M22 9l-6 6',
  pip:'M9 18H3V5h18v5M12 12h10v8H12z',
  full:'M3 9V4h6M15 4h6v5M21 15v5h-6M9 20H3v-5',
  exit:'M8 3v6H2M16 3v6h6M16 21v-6h6M8 21v-6H2',
  prev:'M18 5L8 12l10 7z M5 5v14',next:'M6 5l10 7-10 7z M19 5v14',
  stop:'M5 5h14v14H5Z',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  star:'M12 2.5l3 6.2 6.8 1-4.9 4.8 1.1 6.9-6-3.2-6.1 3.2 1.2-6.9-4.9-4.8 6.8-1z',
  cast:'M2 9V5h20v14h-8M2 12a9 9 0 0 1 9 9M2 16a5 5 0 0 1 5 5M2 20h1v1H2z',
  plus:'M12 4v16M4 12h16',close:'M5 5l14 14M19 5L5 19',
  copy:'M9 9h12v12H9zM5 15H3V3h12v2',browser:'M2 4h20v16H2zM2 9h20M6 6.5h.1',
  external:'M10 5H4v15h15v-6M14 3h7v7M21 3L10 14',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('fill',['play','pause','prev','next','stop'].includes(name)?'currentColor':'none');
  svg.setAttribute('stroke','currentColor');
  svg.setAttribute('stroke-width','1.8');
  svg.setAttribute('stroke-linecap','round');
  svg.setAttribute('stroke-linejoin','round');
  svg.setAttribute('aria-hidden','true');
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',icons[name]);
  svg.append(path);
  return svg;
}
function control(el, name, label) {
  el.replaceChildren(icon(name));
  el.setAttribute('aria-label',label);
  el.title=label;
}
all('[data-icon]').forEach(el=>el.replaceWith(icon(el.dataset.icon)));
all('button[aria-label]').forEach(el=>el.title=el.getAttribute('aria-label'));

const video=$('screen'), stage=$('stage'), dialog=document.querySelector('dialog');
let state, active, player, capture, favoritesOnly=false, last, idleTimer, toastTimer;
const favorites=new Set();
try { for (const id of JSON.parse(localStorage.getItem('relay.saved') || '[]')) favorites.add(id); } catch {}
const make=(type,text,cls)=>{
  const el=document.createElement(type);
  if (text) el.textContent=text;
  if (cls) el.className=cls;
  return el;
};
const notify = text => {
  clearTimeout(toastTimer);
  $('toast').textContent=text;
  $('toast').hidden=false;
  toastTimer=setTimeout(()=>$('toast').hidden=true,4500);
};
const message = text => {
  $('message').textContent=text;
  $('message').hidden=!text;
};
const time=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0');
const pad=n=>String(n).padStart(2,'0');
const channelNumber=c=>'Channel '+pad(state.channels.indexOf(c)+1);
function renderList() {
  if (!state) return;
  $('all').setAttribute('aria-pressed',!favoritesOnly);
  $('saved').setAttribute('aria-pressed',favoritesOnly);
  const q=$('search').value.toLowerCase().trim();
  const filtered=state.channels.filter(c=>(!favoritesOnly || favorites.has(c.id)) &&
      (c.name+' '+c.group+' '+channelNumber(c)).toLowerCase().includes(q));
  $('count').textContent=filtered.length;
  const list=$('channels');
  const frag=document.createDocumentFragment();
  if (!filtered.length) frag.append(make('p',q?'No matching channels.':'Use the star next to a channel to save it here.','empty'));
  for(const c of filtered) {
    const current=active?.id===c.id;
    const row=make('div',null,current?'row current':'row');
    const tune=make('button',null,'tune');
    const thumb=make('span',null,'thumb');
    if (c.poster) {
      const img=make('img');
      img.src=c.poster;
      img.alt='';
      thumb.append(img);
    } else thumb.append(icon('tv'));
    if(current) thumb.append(document.querySelector('.eyebrow .signal').cloneNode(true));
    const caption=make('span',null,'caption');
    caption.append(make('strong',c.name),make('small',c.demo ? channelNumber(c)+'  ·  Demo' : c.group));
    tune.append(thumb,caption);
    tune.setAttribute('aria-current',current);
    tune.title=c.name;
    tune.onclick=()=>select(c,true);
    const star=make('button',null,'icon');
    control(star,'star','Favorite '+c.name);
    star.setAttribute('aria-pressed',favorites.has(c.id));
    star.onclick=()=>{
      if(favorites.has(c.id)) favorites.delete(c.id);
      else favorites.add(c.id);
      try { localStorage.setItem('relay.saved',JSON.stringify([...favorites].filter(id=>state.channels.some(c=>c.id===id)))); } catch {}
      if(favoritesOnly) renderList();
      else star.setAttribute('aria-pressed',favorites.has(c.id));
    };
    row.append(tune,star);
    frag.append(row);
  }
  list.replaceChildren(frag);
}
$('search').oninput=renderList;
$('all').onclick=()=>{favoritesOnly=false;renderList()};
$('saved').onclick=()=>{favoritesOnly=true;renderList()};
function title(name,details,badge) {
  $('title').textContent=name;
  $('meta').replaceChildren(...details.map(line=>make('span',line)));
  $('badge').textContent=badge;
  $('disconnect').hidden=!capture;
  $('prev').hidden=$('next').hidden=!!capture;
  $('resolution').textContent='';
  renderList();
}
function status() {
  const playing=!video.paused;
  document.body.classList.toggle('playing',playing);
  $('activity').textContent=!$('failure').hidden?'Unavailable':playing?'Now playing':'Paused';
  $('center').hidden=playing||!$('failure').hidden;
  control($('toggle'),playing?'pause':'play',playing?'Pause':'Play');
  wake();
}
function wake() {
  clearTimeout(idleTimer);
  stage.classList.remove('sleep');
  if(!video.paused && (!active?.demo || document.fullscreenElement)) {
    idleTimer=setTimeout(()=>{ if(!stage.matches(':focus-within')) stage.classList.add('sleep') },3300);
  }
}
stage.onpointermove=stage.onfocusin=wake;
function reset() {
  if (player) { player.destroy(); player=null; }
  if (capture) { capture.getTracks().forEach(t=>t.stop());capture=null; }
  video.pause();
  video.srcObject=null;
  video.removeAttribute('src');
  video.removeAttribute('poster');
  video.load();
  $('failure').hidden=true;
  $('seek').hidden=true;
  $('timing').textContent='';
}
function failure(reason) {
  reset();
  $('reason').textContent=reason;
  $('failure').hidden=false;
  status();
}
function play() {
  video.play().catch(err=>{
    if(err.name==='AbortError') return;
    if(err.name==='NotAllowedError') status();
    else failure('Playback failed. Check the selected input and its video format.');
  });
}
function select(c,autoplay) {
  reset();
  last=active=c;
  video.loop=!!c.demo;
  if(c.poster) video.poster=c.poster;
  title(c.name,[channelNumber(c),c.group,c.demo?'Silent demo loop':'HLS stream'],c.demo?'DEMO':'HLS');
  status();
  if(window.Hls?.isSupported()) {
    const hls=player=new Hls({enableWorker:true,maxBufferLength:25});
    hls.on(Hls.Events.ERROR,(_event,info)=>{
      if(hls!==player||!info.fatal) return;
      let why='Cannot play this channel. Check the stream format and availability.';
      try {
        const detail=JSON.parse(info.response?.text);
        if(detail.error) why=detail.error;
      } catch {}
      failure(why);
    });
    hls.loadSource(c.path);
    hls.attachMedia(video);
  } else if(video.canPlayType('application/vnd.apple.mpegurl')) video.src=c.path;
  else return failure('This browser does not support HLS. Try a recent Chrome, Edge or Safari browser.');
  if(autoplay) play();
}
function change(by) {
  if(!state||capture) return;
  const index=state.channels.indexOf(active);
  select(state.channels[(index+by+state.channels.length)%state.channels.length],true);
  const row=document.querySelector('.row.current');
  if(row) row.scrollIntoView({block:'nearest'});
}
$('next').onclick=()=>change(1);
$('prev').onclick=()=>change(-1);
$('retry').onclick=()=>active?select(active,true):show('input');
function toggle() {
  if(!$('failure').hidden) return;
  if(video.paused) play(); else video.pause();
}
$('toggle').onclick=$('center').onclick=video.onclick=toggle;
video.onplay=video.onpause=status;
video.onresize=()=>{ $('resolution').textContent=video.videoHeight?video.videoHeight+'p':''; };
video.onerror=()=>{ if(video.error && (video.currentSrc||capture)) failure('This browser could not decode the video.'); };
function meter(el,pos) {
  el.value=pos;
  el.style.setProperty('--pos',(pos/Number(el.max))*100+'%');
}
function progress() {
  const seekable=Number.isFinite(video.duration)&&video.duration>0&&!capture;
  $('seek').hidden=!seekable;
  if(seekable) {
    meter($('seek'),1000*video.currentTime/video.duration);
    $('timing').textContent=time(video.currentTime)+' / '+time(video.duration);
  } else $('timing').textContent=capture?'USB input':video.duration===Infinity?'Live':'';
}
video.ontimeupdate=video.ondurationchange=progress;
$('seek').oninput=()=>{ if(Number.isFinite(video.duration)) video.currentTime=video.duration*$('seek').value/1000; };
function volume() {
  const muted=video.muted||video.volume===0;
  control($('sound'),muted?'mute':'sound',muted?'Unmute':'Mute');
  meter($('volume'),muted?0:video.volume*100);
}
video.onvolumechange=volume;
$('volume').oninput=()=>{video.volume=Number($('volume').value)/100; video.muted=video.volume===0;};
$('sound').onclick=()=>{if(!video.volume){video.volume=.7; video.muted=false;} else video.muted=!video.muted;};
volume();
$('pip').hidden=!document.pictureInPictureEnabled;
$('pip').onclick=async()=>{
  try {if(document.pictureInPictureElement) await document.exitPictureInPicture(); else await video.requestPictureInPicture();}
  catch {notify('Picture in picture is unavailable for this video.');}
};
$('full').onclick=async()=>{
  try {if(document.fullscreenElement) await document.exitFullscreen(); else if(stage.requestFullscreen) await stage.requestFullscreen(); else video.webkitEnterFullscreen();}
  catch {notify('Fullscreen is unavailable.');}
};
document.onfullscreenchange=()=>{
  const full=!!document.fullscreenElement;
  control($('full'),full?'exit':'full',full?'Exit fullscreen':'Fullscreen');
  wake();
};
document.addEventListener('keydown',event=>{
  if(dialog.open||event.ctrlKey||event.altKey||event.metaKey||event.target.closest('button,input,select,a')) return;
  const action={' ':toggle,'m':()=>$('sound').click(),'f':()=>$('full').click(),'/':()=>$('search').focus(),
    'arrowleft':()=>change(-1),'arrowright':()=>change(1)}[event.key.toLowerCase()];
  if(typeof action==='function') { event.preventDefault(); action(); }
});

function show(tab) {
  message('');
  all('.pane').forEach(p=>p.hidden=p.id!==tab);
  all('[data-pane]').forEach(button=>button.setAttribute('aria-pressed',button.dataset.pane===tab));
  if(!dialog.open) dialog.showModal();
}
all('[data-open]').forEach(button=>button.onclick=()=>show(button.dataset.open));
all('[data-pane]').forEach(button=>button.onclick=()=>show(button.dataset.pane));
$('close').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{ $('import').reset(); $('website').value=''; message(''); });
async function copy(text) {
  try {await navigator.clipboard.writeText(text);message('Copied to clipboard.');}
  catch {message('Select the text and copy it manually.');}
}
$('copyRequest').onclick=()=>copy($('request').textContent);
$('copyLink').onclick=()=>copy($('boxLink').value);
$('openHome').onclick=()=>{
  if(state?.homepage) window.open(state.homepage,'_blank','noopener,noreferrer');
};
$('openWebsite').onsubmit=e=>{
  e.preventDefault();
  const u=URL.parse($('website').value);
  if (!u || u.protocol!=='https:' || u.username || u.password) return message('Use your provider’s HTTPS web player link without login details.');
  window.open(u.href,'_blank','noopener,noreferrer');
  dialog.close();
};
async function api(path,body) {
  let response;
  try {
    response=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  } catch {throw new Error('Relay is offline. Restart the server and reload the page.');}
  if(!response.ok) {
    const detail=await response.json().catch(()=>({}));
    throw new Error(detail.error||'Relay could not complete that request.');
  }
  return response.json();
}
function sync(data) {
  state=data;
  $('providerHome').hidden=!state.homepage;
  if(state.homepage) {
    const home=new URL(state.homepage);
    $('providerDomain').textContent=home.host;
    $('homeNote').textContent=(home.protocol==='http:'?'This address uses HTTP. Don’t enter credentials on an insecure page. ':'')+
      'The homepage may only work on the box. Relay sends no device ID.';
  }
  if(active) active=data.channels.find(c=>c.id===active.id);
  $('serverLabel').textContent=state.box?'Sharing with MAG':'Local server';
  $('serverLabel').parentNode.classList.add('online');
  $('adapter').replaceChildren(...state.adapters.map(a=>new Option(a,a)));
  if(!state.adapters.length) $('adapter').add(new Option('No private network found',''));
  $('share').hidden=!!state.box;
  $('shared').hidden=!state.box;
  $('boxLink').value=state.box?.url||'';
  $('clear').hidden=!state.channels.some(c=>!c.demo);
  $('exportInfo').textContent=(state.box?'Sharing with '+state.box.address+'. ':'')+
      ($('clear').hidden?'Only demo loops are available.':'Includes all imported channels and demos.')+
      ' The playlist excludes USB video and operator web apps.';
  renderList();
}
function action(button,run) {
  return async e=>{
    e.preventDefault();
    message('');
    const btn=button||e.currentTarget.querySelector('button');
    btn.disabled=true;
    try { await run(); }
    catch(err) { message(err.message||'The requested change could not be completed.'); }
    finally { btn.disabled=false; }
  };
}
$('import').onsubmit=action($('submitList'),async()=>{
  const file=$('file').files[0],url=$('link').value.trim();
  if(Boolean(file)===Boolean(url)) throw new Error('Choose one local file or provide one HTTPS link.');
  if(file?.size>2*1024*1024) throw new Error('The file is larger than 2 MiB.');
  let text;
  if(file) {
    try {text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());}
    catch {throw new Error('Use a UTF-8 playlist.');}
  }
  message('Checking playlist…');
  const result=await api('import',{url,text,name:$('channelName').value.trim()});
  $('search').value='';
  favoritesOnly=false;
  sync(result);
  dialog.close();
  select(state.channels[0],true);
  const count=result.channels.filter(c=>!c.demo).length;
  notify('Added '+count+(count===1?' channel.':' channels.')+(result.skipped?' Skipped '+result.skipped+'.':''));
});
$('clear').onclick=action($('clear'),async()=>{
  sync(await api('clear',{}));
  favoritesOnly=false;
  $('search').value='';
  dialog.close();
  select(state.channels[0],true);
  notify('Imported channels removed. Sharing is off.');
});
$('share').onsubmit=action(null,async()=>sync(await api('share',{local:$('adapter').value,box:$('address').value.trim()})));
$('stopShare').onclick=action($('stopShare'),async()=>sync(await api('unshare',{})));

async function listDevices(kind) {
  const isVideo=kind==='video';
  const selectEl=isVideo?$('camera'):$('mic');
  const media=navigator.mediaDevices;
  if(!media?.getUserMedia) throw new Error('Use a supported browser on this computer at 127.0.0.1.');
  let temporary;
  try {
    temporary=await media.getUserMedia({[kind]:true});
    const inputs=(await media.enumerateDevices()).filter(d=>d.kind===kind+'input' && d.deviceId && !['default','communications'].includes(d.deviceId));
    selectEl.replaceChildren(new Option(isVideo?'Select video input':'No audio',''),
        ...inputs.map((d,i)=>new Option(d.label||'Input '+(i+1),d.deviceId)));
    $('startInput').disabled=!$('camera').value;
    message(inputs.length?'Select your capture card from the list.':'No compatible inputs found.');
  } catch { throw new Error('Could not list '+kind+' inputs. Check the USB connection and browser permissions.'); }
  finally { temporary?.getTracks().forEach(t=>t.stop()); }
}
$('videoDevices').onclick=action($('videoDevices'),()=>listDevices('video'));
$('audioDevices').onclick=action($('audioDevices'),()=>listDevices('audio'));
$('camera').onchange=()=>$('startInput').disabled=!$('camera').value;
$('startInput').onclick=action($('startInput'),async()=>{
  const camera=$('camera').value,mic=$('mic').value;
  if(!camera) throw new Error('Select the video input on your capture card.');
  let stream;
  try {
    stream=await navigator.mediaDevices.getUserMedia({
      video:{deviceId:{exact:camera},width:{ideal:1920},height:{ideal:1080}},
      audio:mic?{deviceId:{exact:mic},echoCancellation:false,noiseSuppression:false,autoGainControl:false}:false,
    });
  } catch {throw new Error('Could not open the capture card. Check the inputs and close any other player using it.');}
  if(!dialog.open||$('input').hidden) {stream.getTracks().forEach(t=>t.stop());return;}
  dialog.close();
  reset();
  active=null;
  capture=stream;
  stream.getVideoTracks()[0].onended=()=>{if(capture===stream) failure('The selected input disconnected.');};
  video.srcObject=stream;
  video.loop=false;
  video.muted=!mic;
  title('MAG box',['Local input',mic?'USB audio':'No audio','Use MAG remote'],'USB');
  play();
});
$('disconnect').onclick=()=>select(last||state.channels[0],true);
window.addEventListener('pagehide',()=>capture?.getTracks().forEach(t=>t.stop()));
api('library').then(data=>{
  sync(data);
  // Always start with a local demo. Never tune the provider on page load.
  select(data.channels.find(c=>c.demo),true);
}).catch(err=>{
  $('serverLabel').textContent='Offline';
  failure(err.message);
  $('retry').onclick=()=>location.reload();
});
