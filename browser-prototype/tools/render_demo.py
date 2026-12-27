"""Render three original geometric landscape loops. Requires Python 3.10+, numpy,
OpenCV and FFmpeg on PATH. Run python tools/render_demo.py [ridge tide orbit].
"""
from pathlib import Path
import subprocess
import sys
from math import cos, sin, tau
import numpy as np
import cv2

DEST = Path(__file__).resolve().parents[1] / "demo"
W, H, FPS, SECONDS = 1280, 720, 24, 10
X = np.arange(W, dtype=np.float32)
Y = np.arange(H, dtype=np.float32)[:, None]


def rgb(c):
    return tuple(bytes.fromhex(c)) if isinstance(c, str) else tuple(int(a) for a in c)


def mix(a, b, t):
    return rgb(np.array(rgb(a)) * (1 - t) + np.array(rgb(b)) * t)


def paint(stops):
    positions, colors = zip(*stops)
    colors = np.array([rgb(c) for c in colors])
    rows = np.stack([np.interp(Y, positions, line) for line in colors.T], axis=2)
    return np.repeat(rows, W, axis=1).astype(np.float32)


def glow(img, x, y, w, h, color, strength=1):
    radial = np.exp(-((X - x) / w)**2 - ((Y - y) / h)**2) * strength
    img += radial[..., None] * (np.asarray(rgb(color)) - img)


def finish(img, rng):
    return np.clip(img + rng.normal(0, 1.7, (H, W, 1)), 0, 255).astype(np.uint8)


def poly(img, points, c):
    cv2.fillPoly(img, [np.int32(np.array(points) * 8)], rgb(c), cv2.LINE_AA, 3)


def line(img, pts, color, width=1):
    cv2.polylines(img, [np.int32(np.array(pts) * 8)], False, rgb(color), width, cv2.LINE_AA, 3)


def hill(rng, outline, rough=20):
    pos, ys = zip(*outline)
    h = np.interp(X, pos, ys)
    for k in range(7):
        grid = np.arange(0, W + 100, 92 / 2**k)
        h += np.interp(X, grid, rng.uniform(-1, 1, len(grid))) * rough * .62**k
    return h


def land(img, h, color):
    poly(img, list(zip(X, h)) + [(W, H), (0, H)], color)


def pines(img, rng, h, color, height, count):
    land(img, h, color)
    for x in rng.integers(0, W, count):
        ht = height * rng.uniform(.26, 1)
        y = h[x] + ht * .09
        if y - ht > H:
            continue
        poly(img, [(x - ht*.011, y), (x, y-ht), (x + ht*.011, y)], color)
        for s in (-1, 1):
            branches = [(x, y-ht)]
            for t in np.linspace(.02, .87, 26 if ht > 42 else 7):
                dx = ht * (.018 + t * .142) * rng.uniform(.5, 1.1)
                yy = y - ht + ht*t
                branches.extend([(x + s*dx*.27, yy - dx*.21),
                                 (x + s*dx*.85, yy + dx*.31),
                                 (x + s*dx, yy + dx*.57)])
            poly(img, branches + [(x, y - ht*.15)], color)


def clouds(img, rng, color, n, bottom=300):
    haze = img.copy()
    for _ in range(n):
        x, y = rng.integers(-100, W+100), rng.integers(24, bottom)
        width = rng.integers(80, 370)
        if abs(x-809) < 110:
            continue
        for _ in range(7):
            a, b = x + rng.uniform(-.42,.42)*width, y + rng.uniform(-10,10)
            w = width*rng.random()*.55
            poly(haze, [(a-w, b+3), (a-w*.16, b-2), (a+w, b-5), (a, b+2)], color)
    cv2.addWeighted(haze, .24, img, .76, 0, dst=img)


def birds(frame, phase, x, y, color):
    for j, (dx, dy, size) in enumerate([(0,0,16),(-42,-13,12),(-75,-33,13),
                                         (-108,-41,7),(-28,20,12),(-62,28,8)]):
        a = x + dx
        b = y + dy + 12*sin(phase*2 + j*.59)
        flap = sin(phase*8 + j*2)*size*.36
        poly(frame, [(a-size,b+flap-4), (a-size*.48,b+flap*.52-4), (a,b-1),
                     (a+size*.5,b+flap*.5-5), (a+size,b+flap-6), (a+size*.55,b+flap*.5-3),
                     (a,b+2), (a-size*.48,b+flap*.52-2)], color)


def reflect(img, horizon, t, tint):
    y = Y[horizon:] - horizon
    z = y / (H-horizon)
    noise = np.sin(y*1.1 + X*.036 + 4*t) + np.sin(y*.58 + X*.019 - 3*t)
    dy = (4 + 9*z)*noise + np.sin(10*y + X*.009 + t*2)*6
    m = cv2.remap(img, X + noise*4, horizon - 1 - np.abs(y*1.32 + dy),
                  cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    cv2.addWeighted(m, .66, tint, .34, 0, dst=img[horizon:])


def ridge():
    rng = np.random.default_rng(31)
    img = paint([(0,'693c67'), (130,'d66071'), (260,'ff9163'), (432,'ffdf91')])
    glow(img, 815, 266, 375, 258, 'ffb765', .68)
    glow(img, 815, 265, 162, 162, 'ffe18e')
    img = finish(img, rng)
    cv2.circle(img, (815, 265), 117, rgb('fff6bf'), -1, cv2.LINE_AA)
    clouds(img, rng, 'ffd9a2', 13, 343)
    land(img, hill(rng, [(0,306),(330,241),(575,326),(690,298),(800,341),
                         (950,276),(1100,341),(1280,277)], 19), 'e9876d')
    # Angular planes descending from the lit edge of the ridgeline.
    h = hill(rng, [(0,228),(135,265),(230,195),(285,217),(364,129),
                   (465,255),(490,238),(620,353),(748,392),(902,336),
                   (1084,232),(1193,303),(1280,236)], 22)
    land(img, h, 'a14c62')
    for i in range(1, W-5, 3):
        length = rng.uniform(70,156)
        dx = length * (.47 + .27*np.cos(i*.042) + .24*np.sin(i*.019))
        if h[i+3] > h[i]:
            poly(img, [(i-1,h[i]), (i+4,h[i+3]), (i+16,h[i]+27),
                       (i+dx,h[i]+length), (i+4,h[i]+19)], 'cd6261')
    for i in range(0, W-5, 2):
        if h[i] < 284:
            length = rng.uniform(.33,.95)*(284-h[i])*.6
            col = 'ffae79' if h[i+3] > h[i] else 'd87774'
            poly(img, [(i,h[i]), (i+4,h[i+3]), (i+length*.35, h[i]+length)], col)
    land(img, hill(rng, [(0,257),(258,327),(398,292),(677,407),
                         (850,427),(1040,330),(1280,284)], 19), '894362')
    pines(img, rng, hill(rng, [(0,239),(318,392),(613,462),(819,425),
                               (1074,361),(1280,322)], 12), '643456', 13, 750)
    pines(img, rng, hill(rng, [(0,333),(285,410),(605,481),(884,476),
                               (1152,408),(1280,366)], 14), '41284a', 24, 1150)
    horizon = 488
    tint = paint([(488,'ff9264'),(545,'ffba72'),(706,'7a4162')])[horizon:].astype(np.uint8)
    overlay = np.zeros_like(img)
    pines(overlay, rng, hill(rng, [(0,439),(290,505),(442,539),(538,566),
                                   (755,852),(964,555),(1280,463)], 9), '2c2041', 76, 500)
    overlay[542:] = 0
    for j in range(147):
        a = 386 + rng.integers(-97,141) if j%2 else 1039 + rng.integers(-103,71)
        y = 541 + rng.integers(0,13)
        line(overlay, [(a,y), (a+rng.integers(17,94),y)], '4b2c49')
    overlay[533:542, :517] = rgb('2c2041')
    overlay[532:542, 973:] = rgb('2c2041')
    overlay[528:541, :459] = rgb('2c2041')
    overlay[516:541, 1037:] = rgb('2c2041')
    overlay[539:542, 517:566] = rgb('2c2041')
    overlay[539:542, 927:973] = rgb('2c2041')
    overlay[(overlay[:,:,2] > 3) & (overlay[:,:,2] < 65)] = rgb('2c2041')
    pines(overlay, rng, hill(rng, [(0,525),(225,635),(406,755),(800,1030),
                                   (1050,739),(1280,534)], 18), '191831', 192, 168)
    pines(overlay, rng, hill(rng, [(0,597),(190,782),(440,1140),(980,1160),
                                   (1220,700),(1280,655)], 24), '101329', 328, 57)
    mask = (overlay[:,:,0] > 10).astype(np.uint8)
    def frame(t):
        out = img.copy()
        reflect(out, horizon, t, tint)
        for j in range(115):
            x = int(810 + sin(j*772) * 78 + cos(j*18.1)*32 + 6*sin(t+j))
            y = 491 + int(147*(j/114)**1.6)
            w = 8 + int(7*sin(4*t+j))
            line(out, [(x-w,y), (x+w,y)], 'ffcc85' if j%3 else 'ffe99d')
        for j in range(2):
            birds(out, t, (695 + t/tau*1580 + j*790) % 1580-82, 193 + j*29, '4a273f')
        cv2.copyTo(overlay, mask, out)
        return out
    return frame


def sailboat(img, t):
    # Couple heave, pitch and flag movement to the wave period.
    angle = .028 * sin(t*4+1.1) - .034
    a, b = 516 + 10*sin(t), 486 + 4*sin(t*4)
    def pts(path):
        return [(a+x*cos(angle)-y*sin(angle), b+x*sin(angle)+y*cos(angle)) for x,y in path]
    def shape(path, c):
        poly(img, pts(path), c)
    navy = '112e49'
    line(img, pts([(-136,-23), (-8,-342), (133,-23)]), '51616a')
    line(img, pts([(-8,-10), (-8,-358)]), navy, 3)
    line(img, pts([(-7,-304),(86,-16), (122,-23), (117,-32)]), navy)
    shape([(-8,-355),(-46,-350+sin(12*t)*3),(-8,-345)], 'eb4c30')
    # Windward edge of the broad, lit mainsail.
    shape([(-13,-330),(-55,-288),(-87,-239),(-111,-183),(-127,-126),
           (-131,-61),(-13,-70)], 'fff8e1')
    shape([(-13,-330),(-40,-270),(-56,-190),(-63,-115),(-62,-65),(-13,-70)], 'ffdfa1')
    shape([(-13,-330),(-26,-236),(-25,-69),(-13,-70)], 'ffb56e')
    for k in range(1, 5):
        y = -68 - 51*k
        line(img, pts([(-13,y),(-69 if k<4 else -36,y-4)]),'f8d889')
    line(img, pts([(-8,-67),(-142,-57)]), navy, 3)
    shape([(-2,-325), (45,-255),(84,-179),(110,-113),(123,-62),
           (3,-43)], 'ff7541')
    shape([(-2,-325), (58,-191), (83,-91), (83,-56), (3,-43)], 'f9452d')
    shape([(-2,-325), (18,-219), (24,-128), (22,-46), (3,-43)], 'cc2d38')
    shape([(1,-149),(93,-157),(98,-144),(1,-137)],'ffd78d')
    shape([(1,-130),(100,-137),(103,-130),(1,-123)],'fff4bd')
    line(img, pts([(-131,-21),(-127,-35),(-75,-31),(-33,-25),(72,-29),(140,-44),(144,-36)]), navy)
    shape([(-74,-23),(-61,-39), (21,-39),(48,-21)], 'ffefc0')
    shape([(-63,-26),(-56,-35),(16,-35),(29,-25)], navy)
    shape([(-145,-27),(-52,-20), (50,-23),(153,-40),(110,-2),(-95,3),(-134,-10)], navy)
    shape([(-140,-23),(-49,-15), (45,-19), (144,-34),(131,-25),(39,-12),
           (-46,-9),(-130,-17)], 'ffb557')
    for k in range(-3, 2):
        cv2.circle(img, np.int32(pts([(k*17,-12)])[0]), 2, rgb(navy), -1, cv2.LINE_AA)
    line(img, pts([(-114,-30),(-114,-13)]), navy)
    line(img, pts([(-89,-41),(-89,-17)]), navy, 2)


def tide():
    rng = np.random.default_rng(25)
    sky = paint([(0,'036097'), (105,'1c98be'), (293,'81dcd4'), (420,'ffefbc')])
    glow(sky, 889, 278, 305, 217, 'ffe097', .75)
    glow(sky, 889, 278, 133, 152, 'fff9cb')
    img = finish(sky,rng)
    cv2.circle(img,(889,278),79,rgb('fffae0'),-1,cv2.LINE_AA)
    clouds(img,rng,'fbfff9',17,260)
    # Backlit cumulus clouds against the horizon.
    for x, y, r in [(43,301,72),(1114,346,39), (1266,298,70),(284,355,35)]:
        for j in range(18):
            u = x + int(r*rng.uniform(-1.84,1.84))
            s = int(r * (1 - .38*abs(x-u)/r) * rng.uniform(.51,1))
            cv2.circle(img, (u,y), s, rgb('fff5d5'), -1, cv2.LINE_AA)
            cv2.circle(img, (u-3,y+9), s, rgb('cae7d8'), -1, cv2.LINE_AA)
        poly(img,[(x-3*r,y+4),(x-r,y-7),(x+3*r,y+6),(x+1.8*r,y+10),
                  (x+2*r,y+r),(x-2*r,y+r),(x-1.7*r,y+10)],'cae7d8')
    land(img,hill(rng,[(0,279),(104,332),(247,309),(422,371),(749,402),
                       (970,385),(1196,327),(1280,346)],10),'69a6ab')
    land(img,hill(rng,[(0,288),(220,380),(500,405),(813,424),
                       (1041,376),(1070,344),(1186,369),(1280,349)],8),'397a8e')
    land(img,hill(rng,[(0,333),(53,345),(138,393),(451,425),
                       (974,417),(1180,379),(1217,341),(1280,305)],7),'194a61')
    base = paint([(404,'51c3c6'),(475,'18a5aa'),(558,'007e98'),(650,'005375'),
                  (720,'082644')])
    glow(base,875,404,132,345,'fae49a',.46)
    img[404:] = base[404:].astype(np.uint8)
    glints = [(rng.normal(),rng.random(),rng.random()*tau) for _ in range(365)]
    waves = [(rng.uniform(-60,W),rng.random(),rng.random()*tau) for _ in range(520)]
    def frame(t):
        out = img.copy()
        birds(out, t, (888+t/tau*1580)%1580-80, 183, '183c51')
        for i in range(20):
            d = ((i+1)/21)**1.88
            y0 = 404 + d*328
            x = np.linspace(0,W,257)
            w = x * .022/(d+.35)
            y = y0 + (1+11*d) * (np.sin(w + 4*t + i*1.7) +
                                .34*np.sin(w*2.17 + t*5 + i*.23))
            if y0 > 487:
                break
            color = mix('2688a5','05526e',d)
            poly(out, list(zip(x,y)) + list(zip(x[::-1],y[::-1]+(1+12*d))),color)
        for a0,d,p in waves:
            y = 404 + d*d*334
            a = a0 + 17*sin(t*3+p)
            b = y + sin(t*4+p)*d*d*9
            w = 4 + d*d*37*(.9+.5*sin(t*4+p))
            c = mix('69efdf','084475',d) if p > 2 else mix('19739c','0d2849',d)
            poly(out, [(a-w,b),(a,b-2*d),(a+w,b-2*d),(a+2*w,b-6*d),(a+w,b+1)], c)
        for j,(off,d,p) in enumerate(glints):
            a = 889 + (58+126*d)*off + 13*sin(p+3*t)
            b = 405 + 353*d*d + 6*d*sin(t*4+p)
            w = (1 + 10*d) * (.94+sin(p+t*5))
            if w > .5:
                c = 'fffacd' if j%3 else 'ffc377'
                line(out,[(a-w,b),(a+w,b)],c,1 if d < .45 else 2)
        for i in range(100):
            d = i/100
            a = 511 + 85*sin(i*146) + 13*sin(t*3+i)
            b = 482 + 235*d*d + 6*sin(t*4+i)
            w = 41 - d*33 + 10*cos(t*3+i)
            line(out,[(a-w,b),(a+w,b)],'0c4358' if a<503 or i<30 else 'f99361',2)
        sailboat(out, t)
        for i in range(7):
            d = i/6
            x = np.linspace(0,W,321)
            w = x*(.025-.013*d)
            y = 496 + d*237 + (5+19*d)*(np.sin(w + 4*t + i*1.7) +
                .45*np.sin(w*1.74 + t*5 + i*.23) + .14*np.sin(w*3.69 - t*3))
            hi = mix('7edac1','0cb0bb',d)
            lo = mix('066b88','031d3c',d)
            poly(out,list(zip(x,y)) + list(zip(x[::-1], y[::-1] + (8+41*d)*
                                               (.5+.48*np.sin(w[::-1]+4*t-2+i*1.7)))),lo)
            line(out,list(zip(x,y)),hi,2)
        return out
    return frame


def orbit():
    rng = np.random.default_rng(7)
    sky = paint([(0,'070d31'),(166,'20185c'),(260,'502a95'),
                 (365,'bb54ad'),(483,'ff998d')])
    glow(sky, 415, 407, 344, 125, 'ffa1a4', .7)
    glow(sky, 347, 156, 95, 95, '8b76ed', .58)
    glow(sky, 347, 156, 58, 58, 'ffe9eb', .78)
    sky = finish(sky,rng)
    space = sky.copy()
    cv2.circle(space, (347,156), 36, rgb('fffbea'), -1, cv2.LINE_AA)
    moon = np.zeros((H,W),np.uint8)
    cv2.circle(moon, (366,140), 35, 255, -1, cv2.LINE_AA)
    cv2.copyTo(sky, moon, space)
    for i in range(1880):
        x, y = rng.integers(0,W), rng.integers(0,406)
        if (x-347)**2 + (y-156)**2 > 47**2:
            c = mix(space[y,x], 'fff6fe', rng.uniform(.09,.85))
            cv2.circle(space,(x,y), int(i % 13 == 0), c, -1,cv2.LINE_AA)
            space[y,x] = c
    twinkles = [(int(rng.integers(0,W)),int(rng.integers(0,370)),rng.random()*tau)
                for _ in range(45)]
    overlay = np.zeros_like(sky)
    h = hill(rng,[(0,377),(85,353),(216,407),(310,365),(423,408),
                  (468,370),(593,427),(773,325),(857,378),(987,323),
                  (1041,345),(1147,265),(1280,339)],21)
    land(overlay,h,'694790')
    for i in range(0, W-5, 3):
        if h[i+3] < h[i]:
            depth = rng.uniform(.24,.78)*(412-h[i])
            poly(overlay, [(i,h[i]), (i+4,h[i+4]), (i-depth*.46, h[i]+depth)],
                 'd690c4' if h[i]<355 else '9962a3')
    land(overlay,hill(rng,[(0,344),(88,310),(356,420),(568,452),
                           (951,357),(1148,425),(1280,355)],17),'402876')
    pines(overlay, rng, hill(rng, [(0,342),(284,419),(545,461),(912,412),
                                   (1280,339)], 15), '231c57', 14, 850)
    pines(overlay, rng, hill(rng, [(0,377),(272,445),(472,466),(773,446),
                                   (993,450),(1280,373)], 10), '14163c', 28, 736)
    pines(overlay, rng, hill(rng, [(0,394),(197,447),(284,469),(418,560),
                                   (574,544),(787,452),(934,453),(1280,416)], 5),
          '0d0f2a', 89, 442)
    pines(overlay, rng, hill(rng, [(0,443),(142,481),(425,893),(943,815),
                                   (1185,475),(1280,454)], 8), '060d22', 186, 127)
    # Cabin, window muntins and warm lamplight on the lakeside.
    poly(overlay,[(804,451),(804,411),(838,380),(906,380),
                  (924,412),(924,451)],'151432')
    poly(overlay,[(805,410),(836,372),(869,408),(869,452),(805,452)],'592745')
    poly(overlay,[(794,412),(836,366),(910,371),(938,413),(871,412),(836,377),
                  (802,414)],'0b102b')
    line(overlay,[(794,412),(836,366),(910,371)],'7f6bb3',2)
    poly(overlay,[(885,384),(885,363),(896,363),(896,391)],'0a1027')
    for x in (818, 844, 881, 902):
        poly(overlay,[(x,421),(x+11,421),(x+11,437),(x,437)],'ffb260')
        line(overlay,[(x+5,421),(x+5,437)],'924540')
        line(overlay,[(x,427),(x+11,427)],'924540')
    cv2.circle(overlay,(836,398),5,rgb('ffdf80'),-1,cv2.LINE_AA)
    ground = np.float32(overlay)
    glow(ground,846,435,83,24,'ff692a',.28)
    glow(ground,861,457,91,4,'ffab68',.48)
    overlay = ground.astype(np.uint8)
    mask = (overlay[:,:,2] > 0).astype(np.uint8)
    hzn = 469
    tint = paint([(hzn,'1a114b'),(560,'210942'),(720,'080922')])[hzn:].astype(np.uint8)
    # Render light curtains at half resolution, then upsample before compositing.
    x, y = X[::2], Y[:hzn:2]
    def frame(t):
        out = space.copy()
        for a,b,p in twinkles:
            if (a-347)**2 + (b-156)**2 > 45**2:
                w = max(0.,cos(2*t+p))
                c = mix(out[b,a],'fff3ef',.7*w)
                line(out,[(a-3*w,b),(a+3*w,b)],c)
                line(out,[(a,b-5*w),(a,b+5*w)],c)
                out[b,a] = mix(out[b,a],'fff3ef',w)
        light = np.zeros((len(y),len(x),3), np.float32)
        for i, color in enumerate([(54, 239, 129), (136, 42, 212), (36, 173, 211)]):
            u = x + i*87 + 23*sin(t+i)
            # A gently skewed, folded magnetic curtain with intermittent vertical rays.
            base = (99 + i*58 + 146*np.cos(u*.0045 + .34*sin(t+i)) +
                    33*np.sin(u*.012 + .54*sin(t*2)) + 8*np.sin(u*.035+t) +
                    12*np.sin(u*.0025+i))
            base += 96*np.sin(x*.0023)
            dist = base - y
            energy = (.68 + .17*np.cos(.046*x + sin(t)) +
                      .09*np.sin(.111*x + 3*t) + .058*np.sin(.332*x-t) +
                      .06*np.cos(.505*x + 7*sin(t)))
            band = np.exp(-np.abs(dist)/np.where(dist>0, 67., 11.).astype(np.float32))
            band *= (.7 + .3*np.sin(u*.008 + 2*sin(t)+i)) * energy
            band *= np.minimum(1.,np.abs(x-350)/400.)
            light += band[:,:,None] * np.array(color,np.float32)
        curtain = cv2.resize(light, (W,hzn),interpolation=cv2.INTER_LINEAR)
        cv2.add(out[:hzn],curtain,out[:hzn],dtype=cv2.CV_8U)
        for i in range(2):
            d = (t/tau*2 + .7 + i*.64) % 1
            if d < .21:
                a, b = 470 + i*566 - d*1424, 27+i*63 + d*618
                for j in range(18):
                    u, v = int(a + j*8), int(b - j*3.5)
                    if v < 4:
                        continue
                    c = mix(out[v,u], 'ecfbff', (1-j/18)*sin(d/.21*tau*.5))
                    line(out,[(u,v),(u+8,v-3.5)],c)
        cv2.copyTo(overlay,mask,out)
        reflect(out,hzn,t,tint)
        for j in range(37):
            a = int(855 + cos(j*35.2)*48 + 10*sin(3*t+j))
            b = int(473 + (j/37)**1.5*132)
            w = int(8 + 7*sin(4*t+j))
            line(out,[(a-w,b),(a+w,b)],mix('ffba7b','421643',j/37))
        return out
    return frame


def render(name):
    out = DEST / name
    out.mkdir(exist_ok=True, parents=True)
    frame = {"ridge": ridge, "tide": tide, "orbit": orbit}[name]()
    cv2.imwrite(str(out / "poster.jpg"), frame(0)[:, :, ::-1], [cv2.IMWRITE_JPEG_QUALITY, 93])
    cmd = [
        "ffmpeg", "-loglevel", "error", "-nostdin", "-y",
        "-f", "rawvideo", "-pixel_format", "rgb24", "-framerate", str(FPS),
        "-video_size", f"{W}x{H}", "-i", "pipe:0", "-f", "lavfi", "-i",
        "anullsrc=channel_layout=stereo:sample_rate=48000", "-t", str(SECONDS),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-profile:v", "main",
        "-threads", "4", "-preset", "medium", "-crf", "23", "-g", str(FPS*2),
        "-sc_threshold", "0", "-flags", "+cgop", "-c:a", "aac", "-b:a", "96k",
        "-f", "hls", "-hls_time", "2", "-hls_playlist_type", "vod",
        "-hls_flags", "independent_segments", "-hls_segment_filename", "part%02d.ts",
        "index.m3u8",
    ]
    with subprocess.Popen(cmd, cwd=out, stdin=subprocess.PIPE) as p:
        for j in range(FPS * SECONDS):
            p.stdin.write(frame(tau * j / (FPS * SECONDS)).tobytes())
        p.stdin.close()
        if p.wait():
            raise RuntimeError(f"FFmpeg failed while encoding {name}.")
    print(f"Wrote {out}", flush=True)


if __name__ == "__main__":
    for scene in sys.argv[1:] or ["ridge", "tide", "orbit"]:
        render(scene)
