#!/bin/bash
# Voice -> sound -> picture -> one MP4. PY needs kokoro-onnx, numpy, scipy and soundfile;
# KOKORO is a folder with k.onnx and v.bin. SKIP_VOICE=1 keeps the recorded narration.
set -e; cd "$(dirname "$0")"
PY=${PY:-$HOME/.cache/almina-tts/venv/bin/python}; KOKORO=${KOKORO:-$HOME/.cache/almina-tts}
V=${VLANG:+$VLANG/}; NAME=launch-video${VLANG:+-$VLANG}; A=audio${VLANG:+/$VLANG}   # VLANG=ml after ml/record.mjs makes the Malayalam film
[ -n "$VLANG" ] && "$PY" "$VLANG/cut.py"
[ -n "$SKIP_VOICE$VLANG" ] || "$PY" make_voice.py "$KOKORO/k.onnx" "$KOKORO/v.bin"
( "$PY" make_sound.py ${VLANG:-en} && ./master.sh $A ) & s=$!
node render.mjs --fps "${FPS:-60}" --jobs "${JOBS:-5}" ${VLANG:+--lang $VLANG}
wait $s
python3 - "$V" "$NAME" <<'P'
import json, sys
f=lambda t:'%02d:%02d:%02d,%03d'%(t//3600,t//60%60,t%60,round(t%1*1000)%1000)
open(f'out/{sys.argv[2]}.srt','w').write(''.join(f"{i}\n{f(l['start'])} --> {f(l['end']+.25)}\n{l['text']}\n\n" for i,l in enumerate(json.load(open(sys.argv[1]+'timeline.json'))['lines'],1)))
P
ffmpeg -y -loglevel error -f concat -safe 0 -i out/parts.txt -i $A/mix.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -shortest -movflags +faststart out/$NAME.mp4
rm -f out/part-*.mp4 out/parts.txt
