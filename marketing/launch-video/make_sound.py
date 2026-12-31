"""Original score and sound effects, made from scratch with numpy, mixed under the narration.
Writes separate voice, music and effects tracks so any one can be swapped."""
import json, sys, numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt, fftconvolve, resample_poly
SR = 48000; ml = len(sys.argv) > 1 and sys.argv[1] != 'en'; A = f'audio/{sys.argv[1]}' if ml else 'audio'
tl = json.load(open('timeline.json')); L = {l['id']: l for l in tl['lines']}; own = json.load(open(f'{sys.argv[1]}/timeline.json')) if ml else tl
D = own['duration']; n = int(D*SR); N1, N2 = own.get('bars', [8, 12])
wr, wc = np.array(own.get('warp', [[0, 0], [D, D]])).T
U = lambda t: float(np.interp(t, wc, wr))+max(0, t-wc[-1])          # the film's clock -> real seconds
s, e = (lambda k: L[k]['start']), (lambda k: L[k]['end'])
R0, R1 = s('again')-.15, e('again')+.25
PIN, ROOMS, CONF, OK, LIST = 19.02, e('pin')+.42, e('rooms')+.32, s('booked')-.06, e('booked')+.75
VOICE, INSTA, WED, TEACH, DAWN, END = s('voice')-.35, s('insta')-.35, s('wedding')-.35, s('teach')-.35, s('morning')-.75, s('end')-.35
WAIT = s('total')+1.9
MARKS = (R0, R1, PIN, ROOMS, CONF, OK, LIST, VOICE, INSTA, WED, TEACH, DAWN, END, WAIT); cs, ce = s, e
R0, R1, PIN, ROOMS, CONF, OK, LIST, VOICE, INSTA, WED, TEACH, DAWN, END, WAIT = map(U, MARKS); s, e = (lambda k: U(cs(k))), (lambda k: U(ce(k)))   # music follows real time
rng = np.random.default_rng(7)
def filt(x, kind, f, o=2): return sosfilt(butter(o, np.array(f)/(SR/2), kind, output='sos'), x, axis=0)
def T(d): return np.arange(int(d*SR))/SR
def env(d, a=.005, r=None, k=5): t = T(d); return np.minimum(1, t/a)*np.exp(-k*t/d)*np.minimum(1, (d-t)/.01)
hz = lambda m: 440*2**((m-69)/12)
def add(bus, x, t, g=1, pan=0):
    if bus is fx: t = U(t)
    i = int(t*SR); 
    if x.ndim == 1: x = np.stack([x*np.cos((pan+1)*np.pi/4), x*np.sin((pan+1)*np.pi/4)], 1)*1.2
    if i < 0: x = x[-i:]; i = 0
    m = min(len(x), len(bus)-i)
    if m > 0: bus[i:i+m] += g*x[:m]
def reverb(x, d=2.2, mix=.25, lp=5200):
    t = T(d); ir = filt(rng.standard_normal((len(t), 2))*np.exp(-5.5*t/d)[:, None], 'low', lp); ir /= np.sqrt((ir**2).sum(0)); 
    return x + mix*np.stack([fftconvolve(x[:, c], ir[:, c])[:len(x)] for c in (0, 1)], 1)
fx = np.zeros((n, 2))
# ---- instruments
def keys(m, d, v=1):
    t = T(d); f = hz(m); return v*np.sin(2*np.pi*f*t + 1.5*np.exp(-6*t)*np.sin(2*np.pi*f*t) + .35*np.exp(-16*t)*np.sin(2*np.pi*f*7*t))*env(d, .006, k=3.6)
def pluck(m, d=.5, v=1):
    t = T(d); f = hz(m); return v*(np.sin(2*np.pi*f*t)+.28*np.sin(2*np.pi*4*f*t)*np.exp(-28*t)+.1*np.sin(2*np.pi*2*f*t))*env(d, .003, k=7)
def pad(ms, d, bright=1400):
    t = T(d); x = np.zeros((len(t), 2))
    for m in ms:
        for c in (0, 1):
            for det in (-.07, .05, .11):
                f = hz(m+det*(1 if c else -1)); ph = rng.random()*6.28
                x[:, c] += sum(np.sin(2*np.pi*f*h*t+ph*h)/h**1.5 for h in (1, 2, 3, 4, 5))
    x = filt(x, 'low', bright)/len(ms)/3; a = min(.9, d/3); g = np.minimum(1, t/a)*np.minimum(1, (d-t)/a); return x*g[:, None]
def kick():
    t = T(.32); return np.sin(2*np.pi*(48*t+ 95*(1-np.exp(-32*t))/32))*env(.32, .002, k=6)
def clap(): x = filt(rng.standard_normal(int(.2*SR)), 'band', [1100, 5200]); return x*env(.2, .001, k=9)
def hat(o=0): d = .16 if o else .05; return filt(rng.standard_normal(int(d*SR)), 'high', 8200)*env(d, .001, k=6)
def bass(m, d): t = T(d); f = hz(m); return np.tanh(1.5*np.sin(2*np.pi*f*t)+.25*np.sin(4*np.pi*f*t))*np.minimum(1, t/.008)*np.minimum(1, (d-t)/.05)*np.exp(-.9*t)
# ---- score: D major, eight bars to the booking, twelve more to sunrise
mus, drm = np.zeros((n, 2)), np.zeros((n, 2)); BAR = (OK-R1)/N1; B = BAR/4
CH = [([62, 66, 69, 73, 76], 38), ([59, 66, 69, 74, 78], 35), ([55, 62, 66, 71, 74], 43), ([57, 62, 64, 69, 71], 33)]
add(mus, pad([45, 52, 57, 60, 64, 71], s('lost')+.4, 900), 0, .5); add(mus, pad([41, 48, 53, 57, 64], R0-s('lost')+.9, 800), s('lost')-.5, .55)
for i in range(int(s('lost')-1)): add(mus, pluck(76 if i % 4 == 3 else 69, .9), .35+i*1.0, .05, -.3)
bars = [(R1+i*BAR, i) for i in range(N1)]+[(OK+i*BAR, i+N1) for i in range(N2)]
for t0, i in bars:
    ch, b = CH[(i-N1) % 4]; quiet = t0+BAR*.5 > WAIT and t0 < OK-.01; thin = WED-1 < t0 < TEACH-.6; last = t0 > DAWN-BAR*1.1
    add(mus, pad(ch, BAR*1.12, 1500 if i < N1 else 2100), t0-.03, .34)
    if quiet: continue
    for q, v in ((0, 1), (1.5, .62), (2.75, .7)):
        for m in ch[1:]: add(mus, keys(m, 1.3, v), t0+q*B, .058, (m-68)/22)
    for q, d in ((0, 1.35), (1.5, .8), (2.5, 1.3)): add(mus, bass(b if q != 2.5 else b+(7 if i % 2 else 0), d*B), t0+q*B, .2)
    if i >= N1//2:
        for q in range(8):
            if (q*3+i) % 5 != 1: add(mus, pluck(ch[(q*2+i) % 5]+12, .45), t0+q*B/2, .07*(1 if q % 2 == 0 else .7), .5*np.sin(q*1.7+i))
    if not thin:
        for q in range(4):
            add(drm, kick(), t0+q*B, .34 if not (last and q == 3) else 0)
            if q % 2: add(drm, clap(), t0+q*B, .13, .05)
    for q in range(8): add(drm, hat(q == 7), t0+(q*.5+(.045 if q % 2 else 0))*B, .05 if q % 2 else .028, .25)
g = pad([50, 57, 62, 66, 69, 76], END-DAWN+1.4, 2600); add(mus, g, DAWN-.1, .62)
t = DAWN+.9; i = 0
while t < END+BAR*2.1:
    ch, b = CH[(i//8) % 4]; add(mus, pluck(ch[(i*2) % 5]+12, .9), t, .075, .5*np.sin(i)); 
    if i % 8 == 0:
        for m in ch: add(mus, keys(m, 2.6, .9), t, .06, (m-68)/22)
        add(mus, bass(b, BAR*.9), t, .17)
    if t > END: add(drm, kick(), t, .24 if i % 2 == 0 else 0); add(drm, hat(), t+B/2 if i % 2 else t, .03, .25)
    t += B/2; i += 1
fin = U(cs('end')+2.05)
for m in (38, 50, 57, 62, 66, 69, 74, 81): add(mus, keys(m, 3.1, 1), e('end')+.08, .085, (m-62)/30)
for m in (38, 50, 57, 62, 66, 69, 76, 81): add(mus, keys(m, 4.6, 1), max(fin, D-4.6)-.0, .055, (m-62)/30)
pump = np.ones(n)
for t0, i in bars:
    for q in range(4):
        a = int((t0+q*B)*SR); w = T(.26); pump[a:a+len(w)] = np.minimum(pump[a:a+len(w)], .72+.28*(w/.26)[:max(0, n-a)])
mus = reverb(mus*pump[:, None], 2.6, .3)+reverb(drm, .7, .1)
# ---- effects, placed on the film's own clock
R0, R1, PIN, ROOMS, CONF, OK, LIST, VOICE, INSTA, WED, TEACH, DAWN, END, WAIT = MARKS; s, e = cs, ce; fin = s('end')+2.05
def whoosh(d, up=True, lo=300, hi=5200):
    x = rng.standard_normal(int(d*SR)); t = np.linspace(0, 1, len(x)); out = np.zeros_like(x); seg = 24
    for k in range(seg):
        c = (k+.5)/seg; f = lo*(hi/lo)**(c if up else 1-c); w = np.clip(1-np.abs(t-c)*seg, 0, 1); a, b = int(max(0, (c-1.6/seg))*len(x)), int(min(1, c+1.6/seg)*len(x)); out[a:b] += filt(x[a:b], 'band', [f*.7, min(f*1.5, 21000)])*w[a:b]
    return out*np.sin(np.pi*t)**1.6
def pop(f=520, d=.09): t = T(d); return np.sin(2*np.pi*(f*t+f*.9*(1-np.exp(-50*t))/50))*env(d, .002, k=6)
def bell(m, d=1.6): t = T(d); f = hz(m); return (np.sin(2*np.pi*f*t)+.4*np.sin(2*np.pi*2.76*f*t)*np.exp(-5*t)+.2*np.sin(2*np.pi*5.4*f*t)*np.exp(-12*t))*env(d, .002, k=6)
def click(): return filt(rng.standard_normal(int(.02*SR)), 'band', [1800, 7000])*env(.02, .0005, k=6)+.6*pop(240, .02+.03)[:int(.02*SR)]
def thud(): t = T(.35); return np.sin(2*np.pi*(55*t+70*(1-np.exp(-25*t))/25))*env(.35, .002, k=7)
def notif(t, g=.3): add(fx, bell(81, .7), t, g*.6, -.1); add(fx, bell(86, .9), t+.11, g*.6, .1)
W = lambda t, d=.6, g=.3, up=True, pan=0: add(fx, whoosh(d, up), t-d*.5, g, pan)
night = np.zeros(n)
for k in range(int(U(R1)/.62)+1):
    for j in range(4):
        a = T(.028); c = np.sin(2*np.pi*4350*a)*np.sin(np.pi*a/.028)**2; i = int((k*.62+j*.045+.1)*SR); night[i:i+len(c)] += c[:max(0, n-i)]
night *= np.interp(np.arange(n)/SR, [0, .4, U(s('lost')-.6), U(s('lost')), U(R0+.6), U(R1), U(R1+1)], [0, 1, 1, 0, 0, 1, 0]); add(fx, night, 0, .028, .35)
notif(.7); add(fx, thud(), .7, .22)
add(fx, click(), s('asleep')+.3, .55, .5)
for k in range(15): add(fx, click(), s('lost')-.4+1.2*(k/15)**1.0, .16, -.2+.03*k)
add(fx, pop(330, .16), s('lost')+.95, .34)
x = whoosh(U(R1)-U(R0), True, 200, 7000); add(fx, x, R0, .5)
t = T(U(R1)-U(R0)-.1); add(fx, np.sin(2*np.pi*np.cumsum(500+900*np.abs(np.sin(2*np.pi*7*t))+700*t)/SR)*np.sin(np.pi*t/t[-1])**2, R0, .045)
W(R1+.25, .8, .34); add(fx, pop(430), R1+.35, .22)
notif(e('awake')-.55, .22)
for i in range(3): add(fx, pop(440+90*i), s('answers')+2.25+i*.13, .22, -.1+.1*i)
add(fx, click(), PIN-.05, .55); W(PIN+.3, .7, .34)
add(fx, pop(470), s('pin')-.05, .22, .3); d3 = e('pin')-.75; add(fx, whoosh(.3, False, 500, 6000), d3, .22); add(fx, thud(), d3+.27, .7); add(fx, bell(74, .5), d3+.29, .1); add(fx, pop(520), d3+.45, .2, .3)
W(ROOMS+.25, .7, .34, True, .2); ck = s('rooms')+.95
sh = filt(rng.standard_normal(int(1.05*SR)), 'band', [5000, 9000])*np.sin(np.pi*np.linspace(0, 1, int(1.05*SR)))**2; add(fx, sh, ck, .07)
for i, m in enumerate((79, 83, 67)): add(fx, bell(m, .4), ck+.2+i*.32, .13, -.5+.5*i)
W(s('rooms')+2.95, .8, .3); W(CONF+.25, .7, .28, True, .2)
for i in range(3): add(fx, click(), s('total')+.05+i*.28, .22, .3)
for k in range(14): add(fx, click(), s('total')+1.0+.5*(k/14)**1.5, .1, .3)
add(fx, pop(500), s('total')+1.75, .26, .3)
rd = U(OK)-U(WAIT)-.1; add(fx, whoosh(rd*2, True, 250, 9000)[:int(rd*SR)], WAIT, .2)
for k in range(2): add(fx, thud(), WAIT+.45+k*.95, .3)
add(fx, click(), OK-.2, .75, .2)
add(fx, thud(), OK, .9)
for i, m in enumerate((74, 78, 81, 86, 90)): add(fx, bell(m, 2.0), OK+.03+i*.07, .2, -.4+.2*i)
cr = filt(rng.standard_normal(int(1.8*SR)), 'high', 5200)*env(1.8, .002, k=6); add(fx, cr, OK, .13)
W(LIST+.5, .9, .32, False); add(fx, pop(560), LIST+.95, .3, .3); add(fx, bell(81, .5), LIST+.98, .1, .3)
W(s('list')+2.9, .8, .24); add(fx, pop(400), s('list')+2.95, .25, .4); add(fx, pop(520), s('list')+3.85, .25, .3)
W(VOICE+.3, .7, .3); an = s('voice')+3.05
for t0, f0, d in ((s('voice')+.1, 210, 2.2), (an+.1, 165, 2.2)):   # a wordless murmur: nobody is quoted
    t = T(d); a = np.abs(np.sin(2*np.pi*2.6*t))*np.abs(np.sin(2*np.pi*.9*t+.5)); add(fx, filt(np.sign(np.sin(2*np.pi*np.cumsum(f0*(1+.13*np.sin(2*np.pi*1.7*t)))/SR)), 'band', [320, 1200])*a*np.sin(np.pi*t/d)**.4, t0, .035)
add(fx, pop(520), an, .26, .1)
a = INSTA+.2; W(INSTA+.1, .5, .22)
for i, dt in enumerate((0, .15, .3, 1.35, 1.48, 1.61)): add(fx, pop(380+50*i), a+dt, .2, (-.5 if 0 < i < 3 else .5 if i > 2 else 0))
for i in range(5): add(fx, bell((74, 78, 81, 83, 86)[i], .35), a+.75+i*.55+.6, .07, 0)
W(WED+.2, .8, .34); st = s('wedding')+3.05
add(fx, pop(420), WED+.45, .24, .3); add(fx, click(), st+.02, .8, .3); add(fx, thud(), st+.05, .35); add(fx, pop(500), st+.75, .24, .3); add(fx, bell(69, .8), e('wedding')-.45, .14, .3)
W(TEACH+.25, .6, .26); mg = e('teach')-1.55
for i in range(3): W(s('teach')+.95+i*.62, .5, .24, True, -.5+.5*i); add(fx, pop(300, .12), s('teach')+1.1+i*.62, .2, -.5+.5*i)
W(mg+.35, .8, .3); add(fx, thud(), mg+.55, .5); add(fx, bell(74, .9), mg+.56, .14)
add(fx, whoosh(1.7, True, 200, 6000), DAWN-.5, .26)
for i in range(3): add(fx, pop(480+70*i), e('morning')-.35+i*.5, .22, -.3); add(fx, bell((74, 78, 81)[i], .7), e('morning')-.3+i*.5, .09, -.3)
for k in range(9):                                                 # early birds
    t0 = DAWN+1.4+k*.63+rng.random()*.3
    for j in range(rng.integers(2, 4)): a = T(.07); add(fx, np.sin(2*np.pi*np.cumsum(3100+1500*a/.07+300*np.sin(2*np.pi*40*a))/SR)*np.sin(np.pi*a/.07)**2, t0+j*.1, .02, -.6 if k % 2 else .6)
W(END+.3, .8, .26); add(fx, pop(520), fin, .3); add(fx, bell(86, 1.4), fin+.02, .13)
fx = reverb(fx, 1.4, .14)
# ---- voice, ducking, mix
vo = np.zeros(n)
for l in own['lines']:
    a, sr = sf.read(f"{A}/voice/{l['id']}.wav"); a = resample_poly(a, SR, sr); i = int(l['start']*SR); vo[i:i+len(a)] += a[:n-i]
vo = filt(vo, 'high', 75); lev = np.sqrt(np.maximum(filt(vo**2, 'low', 12, 1), 1e-9)); th = .09; vo *= np.minimum(1, (th/np.maximum(lev, 1e-6))**.45); vo *= .115/np.sqrt((vo[np.abs(vo) > .01]**2).mean())
V = reverb(np.stack([vo, vo], 1), .5, .035, 7000)
act = (np.convolve(np.abs(vo) > .008, np.ones(int(.02*SR)), 'same') > 0).astype(float); k = np.exp(-np.arange(int(.5*SR))/(.11*SR)); duck = np.clip(fftconvolve(act, k/k.sum())[:n], 0, 1)
fade = np.interp(np.arange(n)/SR, [0, .3, D-1.6, D], [0, 1, 1, 0])[:, None]
mus *= .13/np.sqrt((mus[int(U(R1)*SR):int(U(OK)*SR)]**2).mean()); M = mus*(1-.8*duck)[:, None]*fade*.5; F = fx*(1-.3*duck)[:, None]*fade*.8
for name, x in (('voice', V), ('music', M), ('effects', F)): sf.write(f'{A}/{name}.wav', x.astype(np.float32), SR, subtype='FLOAT'); print(name, 'rms', round(float(np.sqrt((x**2).mean())), 4), 'peak', round(float(np.abs(x).max()), 3))
x = V+M+F; sf.write(f'{A}/mix-raw.wav', x.astype(np.float32), SR, subtype='FLOAT'); print('bar', round(BAR, 3), 'dawn is', round((U(DAWN)-U(OK))/BAR, 2), 'bars after the booking')
