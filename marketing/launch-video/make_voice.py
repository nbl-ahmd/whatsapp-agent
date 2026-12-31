"""Speak script.json with Kokoro (Apache-2.0) and write the timeline everything else follows."""
import json, os, sys, numpy as np, soundfile as sf
from kokoro_onnx import Kokoro
model, voices = sys.argv[1:3]
s = json.load(open('script.json')); k = Kokoro(model, voices)
t, out = 1.3, []
for l in s['lines']:
    a, sr = k.create(l['say'], voice=s['voice'], speed=s['speed'], lang='en-us')
    a = np.asarray(a, dtype=np.float32)
    on = np.where(np.abs(a) > 0.012)[0]; a = a[max(0, on[0]-int(.02*sr)):on[-1]+int(.08*sr)]
    f = int(.008*sr); a[:f] *= np.linspace(0,1,f); a[-f*4:] *= np.linspace(1,0,f*4)
    sf.write(f"audio/voice/{l['id']}.wav", a, sr)
    d = len(a)/sr; out.append(dict(id=l['id'], start=round(t,3), end=round(t+d,3), text=l['text'])); t += d + l['after']
json.dump(dict(duration=round(t,2), lines=out), open('timeline.json','w'), indent=1)
for o in out: print(o['id'], o['start'], o['end'])
print('total', round(t,2))
