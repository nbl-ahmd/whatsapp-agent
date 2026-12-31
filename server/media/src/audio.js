/** Sound handling. Everything here is 16-bit mono PCM. */

const FRAME_MS = 10;
// After a stall, catch up a little; never blast seconds of sound at once.
const MAX_CATCH_UP = 5;

/** Turn any 48, 24 or 16 kHz frame from WebRTC into 16 kHz mono. */
export function toMono16k({ samples, sampleRate, channelCount = 1 }) {
  const step = sampleRate / 16_000;
  if (!Number.isInteger(step)) throw new Error(`Cannot convert ${sampleRate} Hz sound`);
  const width = step * channelCount;
  const out = new Int16Array(Math.floor(samples.length / width));
  for (let i = 0; i < out.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < width; j += 1) sum += samples[i * width + j];
    out[i] = sum / width;
  }
  return out;
}

export function toBase64(samples) {
  return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString("base64");
}

export function fromBase64(data) {
  // Copied, because a Buffer may start on an odd byte.
  const bytes = Uint8Array.from(Buffer.from(data, "base64"));
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
}

/**
 * Plays sound at the speed of a real voice. The speech model sends whole
 * sentences at once, while a call needs one 10 ms frame every 10 ms, and
 * silence in between so the line never looks dead.
 */
export class Player {
  constructor({ write, sampleRate = 24_000 }) {
    this.write = write;
    this.sampleRate = sampleRate;
    this.frameSize = (sampleRate * FRAME_MS) / 1000;
    this.chunks = [];
    this.offset = 0;
    this.waiting = [];
  }

  start() {
    if (this.timer) return;
    this.sent = 0;
    this.startedAt = performance.now();
    this.timer = setInterval(() => this.#tick(), FRAME_MS);
  }

  push(samples) {
    if (samples.length) this.chunks.push(samples);
  }

  /** Stop talking now, as a person does when interrupted. */
  clear() {
    this.chunks = [];
    this.offset = 0;
    this.#settle();
  }

  /** Resolves once everything queued so far has been played or cleared. */
  drained() {
    if (!this.chunks.length || !this.timer) return Promise.resolve();
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.clear();
  }

  #settle() {
    for (const resolve of this.waiting.splice(0)) resolve();
  }

  #frame() {
    const frame = new Int16Array(this.frameSize);
    let filled = 0;
    while (filled < frame.length && this.chunks.length) {
      const part = this.chunks[0].subarray(this.offset, this.offset + frame.length - filled);
      frame.set(part, filled);
      filled += part.length;
      this.offset += part.length;
      if (this.offset >= this.chunks[0].length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
    return frame;
  }

  #tick() {
    const due = Math.floor((performance.now() - this.startedAt) / FRAME_MS);
    if (due - this.sent > MAX_CATCH_UP) this.sent = due - MAX_CATCH_UP;
    for (; this.sent < due; this.sent += 1) this.write(this.#frame(), this.sampleRate);
    if (!this.chunks.length) this.#settle();
  }
}
