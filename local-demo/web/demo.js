'use strict';
const $ = id => document.getElementById(id);
const format = n => n.toLocaleString('en-US');
const tabs = document.querySelectorAll('[data-group]');
let group = 'all', report, player;
function element(type,text,cls) {
  const e=document.createElement(type);
  if(text!==undefined) e.textContent=text;
  if(cls) e.className=cls;
  return e;
}
function rows() {
  const list=document.createDocumentFragment();
  for (const c of report.cases) {
    const kind=/^\/sample\/(ridge|orbit|tide)\//.test(c.path)?'media':'portal';
    if(group!=='all'&&group!==kind) continue;
    const details=element('details');
    const summary=element('summary',undefined,'row');
    summary.append(element('strong',c.label),element('span',c.status),element('span',format(c.responseBodyBytes)),
      element('span',c.passed?'✓ Matched':'Different',c.passed?'pass':'fail'));
    const info=element('div',undefined,'info');
    info.append(element('code',c.method+' '+c.path),element('span',
      format(c.requestBodyBytes)+' request body bytes · '+format(c.responseBodyBytes)+' response body bytes · '+format(c.responseWireBytes)+' total response bytes'));
    const digest=(name,value)=>info.append(element('span',name+' · SHA-256'),element('code',value||'Missing'));
    digest('Request at forwarder',c.requestDigest.forwarder);
    digest('Request at mock',c.requestDigest.mock);
    digest('Direct HTTP response',c.httpResponseDigest.direct);
    digest('Forwarded HTTP response',c.httpResponseDigest.forwarded);
    details.append(summary,info);
    list.append(details);
  }
  $('rows').replaceChildren(list);
}
function display(data) {
  report=data;
  const good=data.passed===data.total;
  $('outcome').textContent=good?'All checks passed':'Differences found';
  $('state').classList.toggle('fail',!good);
  $('state').querySelector('svg').style.display=good?'':'none';
  $('summary').textContent=data.passed+' of '+data.total+' matched';
  $('requests').textContent=data.cases.filter(c=>c.checks.request).length+' / '+data.total;
  $('responses').textContent=data.cases.filter(c=>c.checks.fullResponse).length+' / '+data.total;
  $('bytes').textContent=format(data.responseWireBytes);
  $('stamp').textContent='Last checked '+new Date(data.completed).toLocaleTimeString()+' · This computer only';
  rows();
}
function fail(text){ $('error').textContent=text;$('error').hidden=false; }
async function check(fresh) {
  $('run').disabled=true;
  $('outcome').textContent='Checking samples…';
  $('error').hidden=true;
  try {
    const res=await fetch(fresh?'/run':'/report.json',fresh?{method:'POST',headers:{'X-Demo-Run':'verify'}}:{});
    if(!res.ok) throw new Error();
    display(await res.json());
  } catch {
    $('outcome').textContent='Check incomplete';
    fail('Could not complete the local comparison. Restart the demo and try again.');
  } finally {$('run').disabled=false;}
}
for(const tab of tabs) tab.addEventListener('click',()=>{
  group=tab.dataset.group;
  for (const other of tabs) other.setAttribute('aria-pressed',tab===other);
  if(report) rows();
});
$('run').onclick=()=>check(true);
async function preview() {
  const screen=$('screen');
  const {channels}=await (await fetch('/sample/channels')).json();
  const choose=$('channel');
  channels.forEach(c=>choose.add(new Option(c.name,c.id)));
  choose.onchange=()=>{
    const c=channels.find(entry=>entry.id===choose.value);
    player?.destroy();
    screen.poster=c.poster;
    if (window.Hls?.isSupported()) {
      player=new Hls();
      player.on(Hls.Events.ERROR,(_evt,details)=>{if(details.fatal) fail('This browser could not play the local HLS sample.');});
      player.loadSource(c.playlist);
      player.attachMedia(screen);
    } else if(screen.canPlayType('application/vnd.apple.mpegurl')) screen.src=c.playlist;
    else return fail('This browser does not support HLS video.');
    screen.play().catch(()=>{});
  };
  choose.onchange();
}
check(false);
preview().catch(()=>fail('The sample catalogue is unavailable.'));
async function magStatus() {
  try {
    const data=await (await fetch('/mag.json')).json();
    if (!data) { $('magPanel').hidden=true;return; }
    $('magPanel').hidden=false;
    $('magUrl').textContent=$('magUrl').href=data.url;
    const s=data.stats;
    $('magStatus').textContent=s.portalViews+' portal visits · '+s.playlistLoads+' playlist requests · '+s.segments+' video segments';
    $('magTime').textContent=s.lastActivity?'Last request at '+new Date(s.lastActivity).toLocaleTimeString():'Waiting for another device to connect';
    document.querySelector('.mode').textContent='MAG mode';
  } catch { $('magTime').textContent='Activity unavailable'; }
  setTimeout(magStatus,4000);
}
magStatus();
