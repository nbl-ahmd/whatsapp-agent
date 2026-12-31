#!/bin/bash
# Bring the mix to online-video loudness (-14 LUFS) with one steady gain and a peak limiter,
# so the quiet moments before the booking stay quiet.
set -e; cd "$(dirname "$0")"; A=${1:-audio}
loud() { ffmpeg -hide_banner -i "$1" -af "${2}ebur128" -f null - 2>&1 | awk '/^ +I:/{v=$2} END{print v}'; }
C="acompressor=threshold=-16dB:ratio=1.6:attack=15:release=200,"
g=$(echo "-14 - $(loud $A/mix-raw.wav "$C")" | bc)
for _ in 1 2; do
  F="${C}volume=${g}dB,aresample=192000,alimiter=limit=0.8:attack=4:release=60:level=disabled,aresample=48000"
  ffmpeg -y -loglevel error -i $A/mix-raw.wav -af "$F" -c:a pcm_s24le $A/mix.wav
  g=$(echo "$g + (-14 - $(loud $A/mix.wav ""))" | bc)
done
