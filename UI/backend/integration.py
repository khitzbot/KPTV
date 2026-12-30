"""Lab-only integration tests. Temporary SQLite, local browser, local FFmpeg."""
import subprocess,sys,time,tempfile,os,json,socket
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from playwright.sync_api import sync_playwright

root=Path(__file__).resolve().parent
with socket.socket() as sock:
 sock.bind(('127.0.0.1',0))
 port=sock.getsockname()[1]
url=f'http://127.0.0.1:{port}'
def api(path,body=None,method=None,expected=200):
 r=Request(url+'/api/v1/'+path,data=None if body is None else json.dumps(body).encode(),headers={'Content-Type':'application/json'},method=method)
 try:res=urlopen(r,timeout=10)
 except HTTPError as exc:res=exc
 assert res.status==expected,(path,res.status,res.read())
 return json.load(res)
def launch():
 server=subprocess.Popen(['node',str(root/'server.js')],stdin=subprocess.PIPE,env=dict(os.environ,KPTV_TEST_STDIN="1",KPTV_GATEWAY_URL='',KPTV_DB=db,KPTV_PORT=str(port)),creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
 for _ in range(80):
  if server.poll() is not None:raise RuntimeError('Startup failed')
  try:
   if urlopen(url+'/health').status==200:return server
  except OSError:time.sleep(.05)
 server.terminate();raise RuntimeError('No health response')
def waitfor(test):
 for _ in range(80):
  if test():return
  time.sleep(.05)
 raise AssertionError('Timeout')
def browser_tests():
 with sync_playwright() as pw:
  b=pw.chromium.launch()
  errors=[]
  def page(profile):
   p=b.new_page(viewport={'width':1280,'height':720})
   p.set_default_timeout(5000)
   p.on('pageerror',lambda e:errors.append(str(e)))
   p.goto(url+'/?profile='+profile)
   p.wait_for_selector('#sidebar')
   return p
  def press(*ks):
   for k in ks:p.keyboard.press(k)
  def nav(n):p.locator('#sidebar [data-act="nav:'+str(n)+'"]').click()
  def play():p.wait_for_function("!document.querySelector('video').paused && document.querySelector('video').currentTime>0")
  p=page('full')
  other=page('full')
  assert p.evaluate('catalogue.channels.length')==12
  press('f')
  waitfor(lambda:api('full/state')['state'].get('fav')==['ch-wild'])
  other.locator('#sidebar [data-act="nav:1"]').click()
  other.keyboard.press('ArrowDown');other.keyboard.press('f')
  waitfor(lambda:len(api('full/state')['state']['fav'])==2)
  nav(1)
  press('Enter');play();press('ArrowUp');play();press('Escape')
  waitfor(lambda:api('full/state')['state'].get('recent')==['ch-sports','ch-wild'])
  nav(2)
  press('Enter','Enter','ArrowRight','Enter','ArrowLeft','Enter')
  play();press('ArrowRight','Space','Escape','Escape')
  waitfor(lambda:api('full/state')['state'].get('progress',{}).get('film-crossing',0)>.15)
  nav(2)
  press(*(['ArrowRight']*4+['Enter']))
  p.wait_for_selector('[data-series]')
  if '--shot' in sys.argv:p.screenshot(path=str(root/'series.jpg'),quality=90)
  press('Enter','Enter','Enter');play();press('ArrowRight','Escape')
  waitfor(lambda:any(k.startswith('series-') for k in api('full/state')['state']['progress']))
  nav(3)
  p.locator('[data-settings="group:2"]').click()
  p.locator('[data-settings="row:0"]').click()
  waitfor(lambda:api('full/state')['state'].get('prefs',{}).get('clock24'))
  p=page('basic')
  assert p.evaluate('catalogue.channels.length')==8
  assert p.evaluate('catalogue.movies.length')==4
  assert p.evaluate('catalogue.fav.length')==0
  nav(1);press('ArrowDown','ArrowDown','Enter');play()
  assert p.evaluate("/\\/(live\\/4.m3u8|media\\/4.mp4)$/.test(document.querySelector('video').src)")
  press('Escape')
  nav(2);press('Enter','ArrowRight','ArrowRight','Enter','Enter');play()
  assert p.evaluate("document.querySelector('video').src.endsWith('/media/film3.mp4')")
  press('Escape')
  assert not errors,errors
  b.close()
 print('PASS browser playback, stable IDs, episode resume, two devices and two plans')
def transport(i):
 dest=api('full/playback',{'kind':'live','key':i,'format':'hls'})
 subprocess.run(['ffmpeg','-nostdin','-loglevel','error','-xerror','-i',url+dest['url'],'-t','10','-f','null','-'],timeout=35,check=True)
with tempfile.TemporaryDirectory() as folder:
 db=str(Path(folder)/'test.sqlite')
 server=launch()
 try:
  full=api('full/bootstrap')
  assert len(full['epg']['events'])==24
  assert len(api('full/epg?key=ch-wild')['events'])==2
  assert api('full/browse?group=sports&limit=1')['total']==2
  assert api('basic/browse?kind=vod&q=orbit')['total']==1
  api('basic/playback',{'key':'film-night-shift','kind':'vod'},expected=404)
  api('basic/state',{'revision':0,'patch':{'fav':['ch-cinema']}},'PATCH',400)
  api('basic/epg?from=0&to=9999999999',expected=400)
  ad=full['ads']['slots']['home']
  assert api('full/ads',{'slot':'home','campaign':ad['id'],'event':'view'})['accepted']
  assert api('basic/ads')['stats']['views']==0
  with urlopen(Request(url+'/media/1.mp4',headers={'Range':'bytes=0-127'})) as r:
   assert r.status==206 and len(r.read())==128
  browser_tests()
  saved=api('full/state')
  assert saved['state']['saved']==['film-crossing']
  assert api('basic/state')['state']['recent']==['ch-news']
  api('full/state',{'revision':0,'patch':{'recent':[]}},'PATCH',409)
  server.communicate(b"stop",timeout=10)
  server=launch()
  assert saved==api('full/state')
  assert api('full/ads')['stats']['views']>0
  print('PASS APIs, SQLite restart, isolated ad counters, EPG, range and plan checks')
  if '--hls' in sys.argv:
   with ThreadPoolExecutor(4) as pool:
    list(pool.map(transport,['ch-wild','ch-sports','ch-cinema','ch-news']))
   print('PASS four HLS streams decoded')
 finally:
  server.communicate(b"stop",timeout=10)
