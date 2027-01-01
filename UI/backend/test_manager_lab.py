"""Exercise only the bundled local mock, with a disposable database and port."""
import os, subprocess, tempfile, json, time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import sync_playwright
from concurrent.futures import ThreadPoolExecutor

root=Path(__file__).resolve().parent
def test_local():
    with tempfile.TemporaryDirectory() as temp:
        proc=subprocess.Popen(["node",str(root/"manager-lab.js")],
          env=dict(os.environ,KPTV_TEST_STDIN="1",KPTV_MOCK_UI_PORT="0",KPTV_MOCK_DB=str(Path(temp)/"test.sqlite")),
          stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        try:
            landing=proc.stdout.readline().strip()
            assert landing.startswith("http://127.0.0.1:")
            base=landing.split("/stalker_portal")[0]
            def get(suffix):
                with urlopen(base+suffix,timeout=5) as r:return json.load(r)
            assert get("/health")["provider"]=="manager-local-demo"
            full=get("/api/v1/full/bootstrap")
            assert [c["name"] for c in full["catalogue"]["channels"]]==["Alpine Dusk","Ocean Drift","Polar Night"]
            assert len(get("/api/v1/basic/catalogue")["channels"])==2
            assert all(e["continuous"] for e in full["epg"]["events"])
            assert len(full["catalogue"]["movies"])==6 and len(full["series"])==2
            assert "mac" not in json.dumps(full).lower()
            def decode(slug):
                subprocess.run(["ffmpeg","-nostdin","-loglevel","error","-xerror","-i",base+"/stream/"+slug+"/live.m3u8","-t","13","-f","null","-"],timeout=30,check=True)
            with ThreadPoolExecutor(3) as pool:
                list(pool.map(decode,["ridge","tide","orbit"]))
            with sync_playwright() as pw:
                browser=pw.chromium.launch()
                page=browser.new_page(viewport={"width":1280,"height":720})
                page.set_default_timeout(7000)
                errors=[]
                page.on("pageerror",lambda err:errors.append(str(err)))
                page.on("request",lambda request: errors.append(request.url) if not request.url.startswith(base+"/") else None)
                page.goto(landing)
                page.wait_for_selector("#sidebar")
                def shot(name):
                    if os.environ.get("KPTV_CAPTURE"):
                        page.mouse.move(1278,718)
                        page.wait_for_timeout(180)
                        page.screenshot(path=str(root/("mock-"+name+".jpg")),quality=92)
                def nav(i): page.locator('#sidebar [data-act="nav:'+str(i)+'"]').click()
                def key(k):page.keyboard.press(k)
                def playing(src):
                    page.wait_for_function("src=>{let v=document.querySelector('video');return v.src.includes(src)&&!v.paused&&v.currentTime>0}",arg=src)
                shot("dashboard")
                assert page.locator('.thumb').count()==3
                nav(1)
                assert page.locator('.lv-channel').count()==3
                assert 'Continuous broadcast' in page.inner_text("main")
                assert "No upcoming listing" in page.inner_text("main")
                shot("guide")
                key("f")
                key("Enter")
                playing("/stream/ridge/")
                key("ArrowUp")
                playing("/stream/tide/")
                key("Escape")
                key("3")
                playing("/stream/orbit/")
                key("Escape")
                nav(2)
                key("Enter");key("Enter");key("Enter");playing("/media/film0.mp4")
                key("Escape");key("Escape")
                nav(2)
                page.get_by_role("button",name="Series",exact=True).click()
                key("Enter");key("Enter");key("Enter");playing("/media/film0.mp4")
                key("Escape")
                page.goto(landing+"index.php")
                page.wait_for_selector("#sidebar")
                assert page.evaluate("catalogue.fav.join()")=="0"
                assert page.evaluate("catalogue.recent.join()")=="2,1,0"
                page.goto(landing+"?profile=basic")
                page.wait_for_selector("#sidebar")
                assert page.evaluate("catalogue.recent.length")==0
                page.evaluate("document.querySelector('video').canPlayType=()=>''")
                key("2")
                playing("/stream/tide/demo.mp4")
                assert not errors,errors
                browser.close()
                print("PASS local gateway mock, all three live feeds, nested boot, remote, profiles, favourites, history, VOD, episodes, MP4")
        finally:
            proc.communicate("stop",timeout=8)
if __name__=="__main__":test_local()
