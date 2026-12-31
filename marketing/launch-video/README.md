# Launch video

A 72-second product film, 1920×1080 at 60 fps. One night at a resort, twice: first
nobody answers the guest, then the assistant does. Everything is drawn, spoken and
composed by the files here; no stock footage, music or fonts to license.

- `script.json`: the narration. `config.js`: the name, button and contact on the last screen.
- `film.js`, `style.css`: the scenes. Every frame depends only on the time, so it renders the same each run.
- `make_voice.py`: narration with Kokoro (Apache 2.0). Writes `timeline.json`, which times everything else.
- `make_sound.py`, `master.sh`: original music and effects, then loudness.
- `build.sh`: makes `out/launch-video.mp4` and its subtitles. `SKIP_VOICE=1` keeps the narration.

Only show what works. Heron Bay is made up, and its prices match `docs/demo/heron-bay.mjs`.
Forms, reminders and phone calls are left out until customers can use them.

## Malayalam version

Everything specific to it is in `ml/`: `script.json` (narration), `words.js` (on-screen text), `record.mjs` and `cut.py`.

1. `node ml/record.mjs` records the narration with the product's own Malayalam voice. It asks for the Google AI key and never stores it. Add take numbers (`node ml/record.mjs 3`) to record only those again.
2. `VLANG=ml ./build.sh` cuts the recording into lines, fits the picture and music to them, and writes `out/launch-video-ml.mp4`.

`cut.py` prints where it cut each take. If a line starts or ends in the wrong place, put that take's pauses (in seconds) in `audio/ml/cuts.json`, for example `{"5": [1.91, 5.11]}` with one number per gap between phrases. Remove a take's entry after recording it again.
