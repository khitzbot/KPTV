"""Optional regeneration with Python 3, NumPy, Pillow, ffmpeg and Segoe UI."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import subprocess
import numpy as np
import math
import random

root = Path(__file__).resolve().parent
w, h, fps, seconds = 960, 540, 25, 8
font = ImageFont.truetype("segoeuib.ttf", 20)
small = ImageFont.truetype("segoeui.ttf", 17)
scenes = [
    ("Pacific", "042145 0aa6b6 caf9d8 ffefac 155577 0a344e 031b34"),
    ("Dusk", "2a144d c84268 ffaa58 fff1ad 783865 3d244f 160e32"),
    ("Aurora", "050933 354ed3 21e8bf e3fffe 183390 101e54 040b27"),
    ("Solstice", "37175e 9c51c2 ffb0a1 ffdead 653581 301c54 140f31"),
]

def rgb(code):
    return tuple(bytes.fromhex(code))

def generate(i, name, palette):
    sky, mid, horizon, sun, ridge, foot, dark = map(rgb, palette.split())
    rng = random.Random(42+i)
    y = np.arange(h)
    gradient = np.array([np.interp(y,[0,200,320,342,540],c) for c in zip(sky,mid,horizon,mid,dark)]).T
    base = Image.fromarray(np.repeat(gradient.astype(np.uint8)[:,None,:], w, axis=1))
    draw = ImageDraw.Draw(base, "RGBA")
    for _ in range(170):
        x,y = rng.randrange(w),rng.randrange(195)
        draw.ellipse([x,y,x+1,y+1],fill=(*sun,rng.randrange(40,190)))
    sx, sy = [630,340,530,420][i-1], 242
    for r in range(182,83,-3):
        draw.ellipse([sx-r,sy-r,sx+r,sy+r],fill=(*sun,4))
    draw.ellipse([sx-84,sy-84,sx+84,sy+84],fill=sun)
    for layer, ink in enumerate([ridge,foot]):
        pts = []
        for x in range(0,w+1,4):
            d = abs(x-sx)
            alt = 295 + 30*layer - d*(0.34-layer*0.08) + sum(a*math.sin(x/f+i+layer) for a,f in [(20,47),(7,19),(4,5),(2,2)])
            pts.append((x,round(alt)))
        draw.polygon(pts+[(w,330),(0,330)], fill=ink)
    waves = [(rng.randrange(w),rng.randrange(332,h),rng.randrange(4,70),rng.randrange(2,6),rng.random()*6) for _ in range(420)]
    path = root/f"{i}.mp4"
    encoder = subprocess.Popen(["ffmpeg","-loglevel","error","-y","-f","rawvideo","-pix_fmt","rgb24","-s","960x540","-r","25","-i","pipe:0","-f","lavfi","-i",f"sine=frequency={180+40*i}:sample_rate=48000:duration=8","-af","volume=0.06,afade=t=in:d=1,afade=t=out:st=7:d=1","-c:v","libx264","-profile:v","main","-pix_fmt","yuv420p","-crf","21","-preset","veryfast","-g","50","-sc_threshold","0","-c:a","aac","-b:a","64k","-movflags","+faststart",str(path)],stdin=subprocess.PIPE)
    for frame in range(fps*seconds):
        im = base.copy()
        draw = ImageDraw.Draw(im,"RGBA")
        t = frame/(fps*seconds)
        a = math.tau*t
        for x,y,l,n,p in waves:
            x += int(18*math.sin(p+a*n))
            glow = abs(x-sx) < 70 + (y-330)*0.15
            draw.line((x,y,x+l,y),fill=(*sun, int((125 if glow else 32)*(0.64+0.35*math.sin(p+a*n)))),width=2)
        for b in range(6):
            x = int((w+200)*((t+b*0.023)%1)-100)
            y = int(122+abs(b-3)*11+12*math.sin(a*2+b))
            flap = int(5*math.cos(a*11+b))
            draw.line([(x-8,y+flap),(x,y+1),(x+8,y+flap)], fill=dark,width=2)
        draw.text((54,40),f"TEST   /   0{i}     {name.upper()}",font=font,fill="white")
        draw.text((w-54,42),f"00:{frame//fps:02d}:{frame%fps:02d}   25 FPS",font=small,fill="white",anchor="ra")
        draw.line((54,486,w-54,486),fill=(255,255,255,80),width=3)
        draw.line((54,486,54+int((w-108)*t),486),fill="white",width=3)
        encoder.stdin.write(im.tobytes())
    encoder.stdin.close()
    if encoder.wait():
        raise RuntimeError("ffmpeg failed")

if __name__ == "__main__":
    for i,(name,palette) in enumerate(scenes,1):
        generate(i,name,palette)
