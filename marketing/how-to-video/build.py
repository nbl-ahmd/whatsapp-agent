"""Join the pictures, the narration, chapters and subtitles into out/<name>.mp4; python3 build.py client|self. Picture changes take 6 blended frames."""
import json, subprocess, os, re, sys
from concurrent.futures import ThreadPoolExecutor
D = sys.argv[1]; O = f'out/{D}'
M = json.loads(subprocess.check_output(['node', '-e', 'import("./decks.js").then(({decks})=>{const {title,file,chapters}=decks[process.argv[1]];console.log(JSON.stringify({title,file,chapters}))})', D])); F = f"out/{M['file']}"
FPS, N = 30, 6; T = json.load(open(f'timeline-{D}.json')); L = T['lines']; os.makedirs(f'{O}/x', exist_ok=True)
run = lambda *a: subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *a], check=True)
pic = lambda i: f'{O}/b-{i:03d}.png'
with ThreadPoolExecutor(4) as ex:
    list(ex.map(lambda i: run('-loop', '1', '-t', '1', '-r', '30', '-i', pic(i - 1), '-loop', '1', '-t', '1', '-r', '30', '-i', pic(i), '-filter_complex', f'[0][1]xfade=duration={N/FPS}:offset=0,format=rgb24', '-frames:v', str(N), f'{O}/x/{i:03d}-%d.png'), range(1, len(L))))
# A picture appears just before its line starts; frame counts are whole, so sound and picture cannot drift.
cuts = [0] + [round((l['start'] - .2) * FPS) for l in L[1:]] + [round(T['duration'] * FPS)]
def piece(i):
    n = cuts[i + 1] - cuts[i]; still = ['-loop', '1', '-framerate', str(FPS), '-i', pic(i)]
    v = 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setsar=1'
    src, flt = ([*still], f'[0]{v}[v]') if i == 0 else (['-framerate', str(FPS), '-i', f'{O}/x/{i:03d}-%d.png', *still], f'[0]format=rgb24,setsar=1[a];[1]format=rgb24,setsar=1[b];[a][b]concat=n=2,{v}[v]')
    run(*src, '-filter_complex', flt, '-map', '[v]', '-frames:v', str(n), '-r', str(FPS), '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-tune', 'stillimage', '-crf', '24', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-video_track_timescale', '30000', f'{O}/x/{i:03d}.mp4')
with ThreadPoolExecutor(4) as ex: list(ex.map(piece, range(len(L))))
open(f'{O}/list.txt', 'w').write(''.join(f"file 'x/{i:03d}.mp4'\n" for i in range(len(L))))
names = M['chapters']
marks, seen = [], None
for i, l in enumerate(L):
    c = l['ch'] if l['ch'] is not None else (0 if i == 0 else seen)
    if c != seen: marks.append((0 if i == 0 else cuts[i] / FPS, names[c])); seen = c
with open(f'{O}/meta.txt', 'w') as f:
    f.write(';FFMETADATA1\ntitle=' + M['title'] + '\n')
    for i, (t, n) in enumerate(marks): f.write(f"[CHAPTER]\nTIMEBASE=1/1000\nSTART={int(t*1000)}\nEND={int((marks[i+1][0] if i + 1 < len(marks) else T['duration'])*1000)}\ntitle={n}\n")
ts = lambda t: '%02d:%02d:%02d,%03d' % (t // 3600, t // 60 % 60, t % 60, round(t % 1 * 1000) % 1000)
fix = lambda s: s.replace('I D', 'ID').replace('U R L', 'URL').replace('six-digit pin', 'six-digit PIN').replace('that pin', 'that PIN')
subs = []
for l in L:  # one or two sentences at a time, sharing the line's time by length
    parts, cur = [], ''
    for s in re.split(r'(?<=[.!?:])\s+', fix(l['text'])):
        if cur and len(cur) + len(s) > 84: parts.append(cur); cur = s
        else: cur = (cur + ' ' + s).strip()
    parts.append(cur); tot = sum(map(len, parts)); t = l['start']
    for p in parts: d = (l['end'] - l['start']) * len(p) / tot; subs.append((t, t + d, p)); t += d
open(F + '.srt', 'w').write(''.join(f"{i}\n{ts(a)} --> {ts(b)}\n{p}\n\n" for i, (a, b, p) in enumerate(subs, 1)))
run('-f', 'concat', '-safe', '0', '-i', f'{O}/list.txt', '-i', f'audio/{D}.wav', '-i', f'{O}/meta.txt', '-i', F + '.srt', '-map', '0:v', '-map', '1:a', '-map', '3:s', '-map_metadata', '2', '-map_chapters', '2',
    '-c:v', 'copy', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000', '-c:a', 'aac', '-b:a', '128k', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng', '-movflags', '+faststart', F + '.mp4')
print([(f'{int(t//60)}:{int(t%60):02d}', n) for t, n in marks])
