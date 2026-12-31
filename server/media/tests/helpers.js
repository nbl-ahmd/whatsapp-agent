import wrtc from "@roamhq/wrtc";
import { WebSocketServer } from "ws";
import { once } from "node:events";
import { fromBase64, toBase64 } from "../src/audio.js";

const { RTCPeerConnection, nonstandard } = wrtc;
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, what, ms = 8_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(20);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export function tone(hz, sampleRate, seconds, start = 0) {
  return Int16Array.from({ length: Math.round(sampleRate * seconds) }, (_, i) =>
    Math.round(9_000 * Math.sin((2 * Math.PI * hz * (i + start)) / sampleRate)),
  );
}

/** How much of the sound is this one pitch: near 1 for a pure tone, near 0 without it. */
export function share(samples, hz, sampleRate) {
  let real = 0;
  let imaginary = 0;
  let energy = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const angle = (2 * Math.PI * hz * i) / sampleRate;
    real += samples[i] * Math.cos(angle);
    imaginary += samples[i] * Math.sin(angle);
    energy += samples[i] ** 2;
  }
  // Near-silence has no pitch worth naming.
  if (energy / samples.length < 10_000) return 0;
  return (2 * (real ** 2 + imaginary ** 2)) / (samples.length * energy);
}

/** Keeps the last 200 ms and every pitch it has clearly heard. */
export class Ear {
  constructor(pitches) {
    this.pitches = pitches;
    this.heard = new Set();
    this.buffer = [];
  }

  listen(samples, sampleRate) {
    this.buffer.push(...samples);
    const size = sampleRate / 5;
    while (this.buffer.length >= size) {
      const window = this.buffer.splice(0, size);
      for (const hz of this.pitches) if (share(window, hz, sampleRate) > 0.8) this.heard.add(hz);
    }
  }
}

/** A customer's phone. Its offer says "ice-lite", as Meta's does. */
export class Caller {
  constructor({ pitches, speaks }) {
    this.ear = new Ear(pitches);
    this.connection = new RTCPeerConnection();
    this.source = new nonstandard.RTCAudioSource();
    this.voice = this.source.createTrack();
    this.connection.addTrack(this.voice);
    this.connection.ontrack = ({ track }) => {
      this.incoming = track;
      this.sink = new nonstandard.RTCAudioSink(track);
      this.sink.ondata = ({ samples, sampleRate }) => this.ear.listen(samples, sampleRate);
    };
    let at = 0;
    this.talking = true;
    this.timer = setInterval(() => {
      const samples = this.talking ? tone(speaks, 48_000, 0.01, at) : new Int16Array(480);
      at += 480;
      this.source.onData({ samples, sampleRate: 48_000, bitsPerSample: 16, channelCount: 1, numberOfFrames: 480 });
    }, 10);
  }

  async offer() {
    await this.connection.setLocalDescription(await this.connection.createOffer());
    await until(() => this.connection.iceGatheringState === "complete", "the caller's addresses");
    return this.connection.localDescription.sdp.replace("m=audio", "a=ice-lite\r\nm=audio");
  }

  /** Our addresses are removed, so this only connects if we reach out first, as with Meta. */
  accept(sdp) {
    const bare = sdp.replace(/a=candidate:.*\r\n/g, "");
    return this.connection.setRemoteDescription({ type: "answer", sdp: bare });
  }

  close() {
    clearInterval(this.timer);
    this.sink?.stop();
    this.voice.stop();
    this.incoming?.stop();
    this.connection.close();
  }
}

/** Speaks Google's message format. `script(session)` decides what each session does. */
export async function fakeGemini(script) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  const sessions = [];
  server.on("connection", (socket) => {
    const session = {
      texts: [],
      toolResults: [],
      ear: new Ear([440]),
      // Google sends its JSON in binary frames.
      send: (message) => socket.send(Buffer.from(JSON.stringify(message))),
      say: (hz, seconds, text) => {
        session.send({ serverContent: { modelTurn: { parts: [{ inlineData: { data: toBase64(tone(hz, 24_000, seconds)), mimeType: "audio/pcm;rate=24000" } }] } } });
        if (text) session.send({ serverContent: { outputTranscription: { text } } });
      },
      interrupt: () => session.send({ serverContent: { interrupted: true } }),
      hear: (text) => session.send({ serverContent: { inputTranscription: { text } } }),
      done: () => session.send({ serverContent: { turnComplete: true } }),
    };
    sessions.push(session);
    socket.on("close", () => (session.closed = true));
    socket.on("message", (data) => {
      const message = JSON.parse(data);
      if (message.setup) {
        session.setup = message.setup;
        session.send({ setupComplete: {} });
        void script(session, sessions.length);
      }
      if (message.realtimeInput?.text) session.texts.push(message.realtimeInput.text);
      if (message.realtimeInput?.audio) {
        const samples = fromBase64(message.realtimeInput.audio.data);
        session.ear.listen(samples, 16_000);
        session.onSound?.(samples.some((sample) => Math.abs(sample) > 1_000));
      }
      if (message.toolResponse) session.toolResults.push(...message.toolResponse.functionResponses);
    });
  });
  return { url: `ws://127.0.0.1:${server.address().port}`, sessions, close: () => server.close() };
}
