# How-to videos

Two narrated setup guides, each with a PDF of the same slides:

- `client` → `out/ai-included.*`: for AI included customers. We do the Meta setup, so it must never ask them for a developer account or keys.
- `self` → `out/do-it-yourself.*`: for the team and technical users, for their own business or for a client.

Files:

- `decks.js`: which slides each video has, and the slides only one of them uses.
- `slides.js`: slides both can share. The steps come from `src/config/setupGuide.js`; change them there first.
- `render.js`, `style.css`: how a slide looks. The Meta and Google screens are simplified drawings.
- `capture.mjs`, `seed.mjs`: photograph the real app with made-up data into `shots/`. Needs an empty database named `howto_shots`, the API on 4100 (never with the real `.env`: set `PORT` and `DATABASE_URL`), and the web app on 3100 built with the live `NEXT_PUBLIC_API_URL`. Every API call is redirected to this computer.
- For each video: `make_voice.py <model> <voices> client` (Kokoro, as in `../launch-video`), `node stills.mjs client`, `python3 build.py client`. Then the same with `self`.
