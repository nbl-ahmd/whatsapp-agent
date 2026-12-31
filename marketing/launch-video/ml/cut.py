"""Cut the takes into lines at the pauses, then time the film to them.
timeline.json (English) stays the film's own clock; ml/timeline.json maps real seconds onto it."""
import json, math, os, sys, numpy as np, soundfile as sf
SR = 24000; tl = json.load(open('timeline.json')); L = {l['id']: l for l in tl['lines']}; takes = json.load(open('ml/script.json'))['takes']
after = {l['id']: l['after'] for l in json.load(open('script.json'))['lines']}
src = sys.argv[1] if len(sys.argv) > 1 else 'audio/ml'
# Seconds of the pauses to cut at, for a take whose commas are longer than its full stops.
by_hand = json.load(open(f'{src}/cuts.json')) if os.path.exists(f'{src}/cuts.json') else {}
def pauses(a):
    h = 240; r = np.sqrt((a[:len(a)//h*h].reshape(-1, h)**2).mean(1)); on = r > max(.006, .035*np.percentile(r, 95)); out = []; i = 0
    while i < len(on):
        if on[i]: i += 1; continue
        j = i
        while j < len(on) and not on[j]: j += 1
        out.append((i*h, j*h)); i = j
    idx = np.where(on)[0]; return idx[0]*h, (idx[-1]+1)*h, [p for p in out if p[0] > idx[0]*h and p[1] < idx[-1]*h and p[1]-p[0] >= .06*SR]
lines = []
for n, take in enumerate(takes, 1):
    a = np.frombuffer(open(f'{src}/take-{n}.pcm', 'rb').read(), '<i2').astype(np.float32)/32768
    b, e, ps = pauses(a); seg = [(l['id'], w, at, k == len(l['say'])-1) for l in take for k, (w, at) in enumerate(l['say'])]
    size = np.array([sum(c.isalpha() for c in s[1])+4 for s in seg], float); size /= size.sum(); K = len(seg); want = np.cumsum(size)[:-1]
    speech = lambda t: (t-b-sum(max(0, min(t, q)-p) for p, q in ps))/((e-b)-sum(q-p for p, q in ps))
    pos = [speech(p) for p, q in ps]; ln = [min((q-p)/SR, 1.2) for p, q in ps]; M = len(ps); assert M >= K-1, f'take {n}: only {M} pauses for {K} phrases'
    best = np.full((K, M), -1e9); prev = np.zeros((K, M), int)
    for k in range(1, K):
        gain = 3.0 if seg[k-1][3] else 1.6
        for m in range(M):
            sc = gain*ln[m] - 90*(pos[m]-want[k-1])**2
            if k == 1: best[k, m] = sc
            elif m: j = int(np.argmax(best[k-1, :m])); best[k, m] = best[k-1, j]+sc; prev[k, m] = j
    cuts = [int(np.argmax(best[K-1]))]
    for k in range(K-1, 1, -1): cuts.append(prev[k, cuts[-1]])
    cuts = cuts[::-1]
    if str(n) in by_hand: cuts = [int(np.argmin([abs(p/SR-h) for p, _ in ps])) for h in by_hand[str(n)]]
    starts = [b]+[ps[c][1] for c in cuts]; ends = [ps[c][0] for c in cuts]+[e]
    print(f'take {n}: {(e-b)/SR:.1f}s, cut at', ' '.join(f'{ps[c][0]/SR:.2f}({ln[c]:.2f})' for c in cuts))
    i = 0
    for l in take:
        c = len(l['say']); s0, s1 = starts[i], ends[i+c-1]; p, q = max(0, s0-int(.03*SR)), min(len(a), s1+int(.09*SR))
        x = a[p:q].copy(); f = int(.01*SR); x[:f] *= np.linspace(0, 1, f); x[-4*f:] *= np.linspace(1, 0, 4*f)
        lines.append(dict(id=l['id'], text=' '.join(w for w, _ in l['say']), x=x, segs=[((starts[i+k]-p)/SR, l['say'][k][1]) for k in range(c)], dur=len(x)/SR)); i += c
allx = np.concatenate([l['x'] for l in lines]); g = .1/np.sqrt((allx[np.abs(allx) > .01]**2).mean())
os.makedirs('audio/ml/voice', exist_ok=True)
for l in lines:                                    # even out the takes, so short words are not lost
    k = float(np.clip(.1/(g*np.sqrt((l['x'][np.abs(l['x']) > .01]**2).mean())), .7, 1.5))*(1.25 if l['id'] == 'booked' else 1)
    sf.write(f"audio/ml/voice/{l['id']}.wav", np.clip(l['x']*g*k, -.98, .98), SR)
def build(extra):
    t = L['hook']['start']; pts = [(0., 0.)]; out = []
    for l in lines:
        c0, c1 = L[l['id']]['start'], L[l['id']]['end']; pts.append((t, c0))
        for off, at in l['segs'][1:]: pts.append((t+off, c0+at))
        pts.append((t+l['dur'], c1)); out.append(dict(id=l['id'], start=round(t, 3), end=round(t+l['dur'], 3), text=l['text'])); t += l['dur']+after[l['id']]+(extra if l['id'] == 'teach' else 0)
        if l['id'] == 'teach': pts.append((out[-1]['end']+extra+.03, c1+.03))   # wait before the sunrise, not during it
        pts.append((t, c1+after[l['id']]))
    # a long phrase plays slightly slower, and any more than that is a hold once things have settled
    fine = [pts[0]]
    for (r0, c0), (r1, c1) in zip(pts, pts[1:]):
        R, C = r1-r0, c1-c0
        if C > .1 and R > 1.25*C > 0: a = .62*C; fine += [(r0+a*1.25, c0+a), (r1-(C-a)*1.25+.02*C, c0+a+.02*C)]
        if r1 > fine[-1][0]: fine.append((r1, max(c1, fine[-1][1])))
    return t, out, fine
def bars(extra):
    t, out, w = build(extra); r, c = np.array(w).T; U = lambda v: float(np.interp(v, c, r))
    R1, OK, D = U(L['again']['end']+.25), U(L['booked']['start']-.06), U(L['morning']['start']-.75); n1 = round((OK-R1)/2.4); B = (OK-R1)/n1; return n1, B, (D-OK)/B
n1, B, x = bars(0); n2 = math.ceil(x-.12); extra = (n2-x)*B
for _ in range(4): extra += (n2-bars(extra)[2])*B
t, out, w = build(extra)
json.dump(dict(duration=round(t, 2), lines=out, warp=[[round(a, 4), round(b, 4)] for a, b in w], bars=[n1, n2]), open('ml/timeline.json', 'w'), indent=1, ensure_ascii=False)
print('total', round(t, 1), 's; bars', n1, n2, 'of', round(B, 3), 's; dawn at', round(bars(extra)[2], 3), '; extra pause', round(extra, 2)); print('slowest', max(round((b[0]-a[0])/max(b[1]-a[1], 1e-6), 1) for a, b in zip(w, w[1:]) if b[1]-a[1] > .1))
