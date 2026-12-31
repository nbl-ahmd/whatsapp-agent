"""python make_voice.py model voices client|self: speak every line with Kokoro (Apache-2.0) and write audio/<deck>.wav and timeline-<deck>.json."""
import json, subprocess, sys, numpy as np, soundfile as sf
from kokoro_onnx import Kokoro
lines = json.loads(subprocess.check_output(['node', '-e', 'import("./decks.js").then(({decks,beatsOf})=>console.log(JSON.stringify(beatsOf(decks[process.argv[1]]).map(({s,b,last})=>({id:s.id,ch:s.ch??null,say:b.say,after:last?.95:.5})))))', sys.argv[3]]))
k = Kokoro(*sys.argv[1:3]); t, parts, out, sr = 0.8, [np.zeros(int(.8 * 24000), np.float32)], [], 24000
for l in lines:
    a, sr = k.create(l['say'], voice='af_heart', speed=.97, lang='en-us'); a = np.asarray(a, np.float32); assert sr == 24000
    on = np.where(np.abs(a) > .012)[0]; a = a[max(0, on[0] - int(.02 * sr)):on[-1] + int(.08 * sr)]
    f = int(.008 * sr); a[:f] *= np.linspace(0, 1, f); a[-f * 4:] *= np.linspace(1, 0, f * 4)
    gap = np.zeros(int(l['after'] * sr), np.float32); parts += [a, gap]; d = len(a) / sr
    out.append(dict(id=l['id'], ch=l['ch'], start=round(t, 3), end=round(t + d, 3), next=round(t + d + len(gap) / sr, 3), text=l['say'])); t += d + len(gap) / sr
parts.append(np.zeros(int(1.5 * sr), np.float32)); sf.write(f'audio/{sys.argv[3]}.wav', np.concatenate(parts), sr)
json.dump(dict(duration=round(t + 1.5, 3), lines=out), open(f'timeline-{sys.argv[3]}.json', 'w'), indent=1); print(len(out), 'lines', round(t + 1.5), 's')
