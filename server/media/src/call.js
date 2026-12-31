import { Player } from "./audio.js";

/**
 * One phone call: joins the caller's sound to the speech model, and decides
 * what the caller is allowed to hear.
 *
 * The model hears speech directly, so a word check cannot run before it. Google
 * writes the caller's words down separately, sometimes late. So:
 * - an answer waits for those words only a moment (`patienceMs`), and is cut off
 *   if a word that needs a person turns up afterwards;
 * - an action, such as a booking, always waits for them;
 * - in a strict call (`brief.strict`, for health businesses) every answer waits
 *   until the words are complete, which is safer and slower.
 */

const CHUNK = 1_600; // 100 ms at 16 kHz: smaller pieces cost more work and gain nothing
const LOUD = 600; // louder than line noise
const RECENT_CHARS = 400;
const GOODBYE_MS = 15_000;
const LAST_WORDS_MS = 20_000;
// Long enough to connect and read the whole line: its end tells people where to get urgent help.
const FIXED_LINE_MS = 30_000;

const NOT_HEARD =
  "[The caller's last words could not be made out. Do not answer them. Say you did not catch that and ask them to say it again.]";
const WRAP_UP = "[This call must end in a few seconds. Say so kindly, tell them they can write in this chat, and say goodbye.]";
const READ_ALOUD = "Say the text you are given aloud, word for word, calmly and kindly. Add nothing and answer nothing.";

export class Call {
  /**
   * @param {object} options
   * @param {(event: object) => Promise<object>} options.report tells the API what happened
   * @param {(options: object) => Promise<object>} options.openModel starts a speech session
   * @param {(options: object) => Promise<object>} options.answer starts the WebRTC side
   * @param {{ source: string, flags: string }[]} options.screen patterns that must reach a person
   */
  constructor({ id, brief, report, openModel, answer, onEnd = () => {}, holdMs = 4_000, patienceMs = 500, settleMs = 350, maxMs = 600_000, unansweredMs = 60_000 }) {
    this.id = id;
    this.brief = brief;
    this.screen = (brief.screen ?? []).map(({ source, flags }) => new RegExp(source, flags));
    this.reportEvent = report;
    this.openModel = openModel;
    this.answer = answer;
    this.onEnd = onEnd;
    this.holdMs = holdMs;
    this.settleMs = settleMs;
    this.patienceMs = patienceMs;
    this.strict = brief.strict === true;
    this.maxMs = maxMs;
    this.unansweredMs = unansweredMs;

    this.mode = "waiting"; // waiting, live, fixed-line, ended
    this.recent = ""; // the caller's latest words, for the check
    this.callerText = "";
    this.aiText = "";
    this.checked = false; // the caller's words since the last answer were checked
    this.exempt = false; // the next answer is to us, not to the caller
    this.impatient = false; // the next answer has waited long enough
    this.heardTurn = false; // the words behind the current answer were checked
    this.waitingCalls = [];
    this.turns = []; // how long the caller waited, for the log
    this.answering = false;
    this.dropping = false;
    this.held = [];
    this.pcm = [];
    this.pcmLength = 0;
    this.reports = Promise.resolve();
    this.timers = new Set();
  }

  /** Get both sides ready without letting any sound through. Returns our SDP answer. */
  async prepare(offerSdp) {
    const { instructions, tools, speech } = this.brief;
    const [peer, model] = await Promise.allSettled([
      this.answer({
        sdp: offerSdp,
        onAudio: (samples) => this.#fromCaller(samples),
        onLost: () => this.end("connection-lost"),
      }),
      this.openModel({ instructions, tools, speech, on: this.#listeners() }),
    ]);
    this.peer = peer.value;
    this.model = model.value;
    const failure = peer.reason ?? model.reason;
    if (failure || this.mode === "ended") {
      this.#close();
      throw failure ?? new Error("The call ended");
    }
    this.player = new Player({ write: (samples, rate) => this.peer.play(samples, rate) });
    this.#after(this.unansweredMs, () => this.mode === "waiting" && this.end("never-accepted"));
    return this.peer.sdp;
  }

  /** Meta accepted the call: sound may flow both ways from here. */
  start() {
    if (this.mode !== "waiting" || !this.player) return;
    this.mode = "live";
    this.startedAt = Date.now();
    this.player.start();
    this.exempt = true;
    this.model.sendText(this.brief.greeting);
    this.#after(Math.max(this.maxMs - LAST_WORDS_MS, 0), () => {
      if (this.mode !== "live") return;
      this.exempt = true;
      this.endAfterAnswer = true;
      this.model.sendText(WRAP_UP);
    });
    this.#after(this.maxMs, () => this.end("too-long"));
  }

  async end(reason) {
    if (this.mode === "ended") return;
    const wasLive = this.mode !== "waiting";
    this.mode = "ended";
    if (wasLive) this.#saveLines();
    this.#close();
    this.onEnd(reason, { turns: this.turns, interruptions: this.interruptions ?? 0 });
    await this.#report({ type: "ended", reason });
  }

  #close() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.player?.stop();
    this.model?.close();
    this.peer?.close();
  }

  #after(ms, run) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  /** One at a time, so what was said arrives in the order it was said. */
  #report(event) {
    const result = this.reports.then(() => this.reportEvent({ callId: this.id, ...event }));
    this.reports = result.catch(() => {});
    return result.catch((error) => ({ error: error.message, unreachable: true }));
  }

  #fromCaller(samples) {
    if (this.mode !== "live") return;
    this.pcm.push(samples);
    this.pcmLength += samples.length;
    if (this.pcmLength < CHUNK) return;
    const chunk = new Int16Array(this.pcmLength);
    let at = 0;
    for (const part of this.pcm) {
      chunk.set(part, at);
      at += part.length;
    }
    this.pcm = [];
    this.pcmLength = 0;
    if (chunk.some((sample) => Math.abs(sample) > LOUD)) this.lastLoud = performance.now();
    this.model.sendAudio(chunk);
  }

  #listeners() {
    const whenLive = (run) => (value) => {
      if (this.mode === "live") run(value);
    };
    return {
      onCallerText: whenLive((text) => this.#hear(text)),
      onAudio: whenLive((samples) => this.#offer({ audio: samples })),
      onAiText: whenLive((text) => this.#offer({ text })),
      onTools: whenLive((calls) => this.#offer({ calls })),
      onTurnEnd: whenLive(() => this.#offer({ done: true })),
      onInterrupted: whenLive(() => this.#interrupted()),
      onClosed: () => {
        if (this.mode !== "fixed-line") this.end("speech-model-lost");
      },
    };
  }

  /** The caller's words, written down. Every new piece is checked with those before it. */
  #hear(text) {
    this.callerText += text;
    this.recent = (this.recent + text).slice(-RECENT_CHARS);
    if (this.screen.some((pattern) => pattern.test(this.recent))) {
      this.#medical();
      return;
    }
    if (!text.trim()) return;
    this.checked = true;
    this.heardTurn = true;
    this.lastHeard = performance.now();
    if (this.held.length) {
      if (this.strict) this.#releaseWhenSettled();
      else this.#release();
    }
    if (this.waitingCalls.length) this.#callsWhenHeard();
  }

  /** Words arrive in pieces, so wait for a short pause before trusting what we have. */
  #releaseWhenSettled() {
    this.#stopHolding();
    this.holdTimer = this.#after(this.settleMs, () => this.#release());
  }

  #settled() {
    return performance.now() - this.lastHeard >= this.settleMs;
  }

  #mayStart() {
    if (this.exempt || this.impatient) return true;
    return this.checked && (!this.strict || this.#settled());
  }

  /** Something the model wants to say or do. Held until the caller's words are checked. */
  #offer(item) {
    if (this.dropping) {
      if (item.done) this.dropping = false;
      return;
    }
    // An interrupted answer still reports its end, after we have moved on.
    if (item.done && !this.answering && !this.held.length) return;
    if (!this.held.length && (this.answering || this.#mayStart())) {
      this.#let(item);
      return;
    }
    this.held.push(item);
    this.heldSince ??= performance.now();
    if (this.holdTimer) return;
    if (!this.strict) {
      this.holdTimer = this.#after(this.patienceMs, () => {
        this.impatient = true;
        this.#release();
      });
    } else if (this.checked) this.#releaseWhenSettled();
    else this.holdTimer = this.#after(this.holdMs, () => this.#giveUpWaiting());
  }

  #release() {
    this.#stopHolding();
    this.lastHeard = -Infinity;
    const items = this.held;
    this.held = [];
    for (const item of items) this.#offer(item);
  }

  #stopHolding() {
    clearTimeout(this.holdTimer);
    this.timers.delete(this.holdTimer);
    this.holdTimer = null;
  }

  /** The words never came, so the answer cannot be checked. Ask again instead of guessing. */
  #giveUpWaiting() {
    this.holdTimer = null;
    const items = this.held;
    this.held = [];
    if (this.mode !== "live" || !items.length) return;
    this.exempt = true;
    const calls = items.flatMap((item) => item.calls ?? []);
    if (calls.length) return this.#declineCalls(calls);
    this.dropping = !items.some((item) => item.done);
    this.model.sendText(NOT_HEARD);
  }

  #let(item) {
    if (!this.answering) {
      this.answering = true;
      this.heardTurn = this.exempt || this.checked;
      this.impatient = false;
      this.#noteWait();
      this.checked = false;
      this.exempt = false;
      this.#keepLine("caller");
    }
    if (item.audio) this.player.push(item.audio);
    if (item.text) this.aiText += item.text;
    if (item.calls) {
      this.waitingCalls.push(...item.calls);
      this.#callsWhenHeard();
    }
    if (item.done) this.#answered();
  }

  /** An action needs the caller's whole words first, even when the answer did not wait. */
  #callsWhenHeard() {
    clearTimeout(this.callTimer);
    this.timers.delete(this.callTimer);
    const take = () => this.waitingCalls.splice(0);
    if (this.heardTurn && (this.lastHeard === undefined || this.#settled())) return void this.#useTools(take());
    this.callTimer = this.heardTurn
      ? this.#after(this.settleMs, () => this.#callsWhenHeard())
      : this.#after(this.holdMs, () => this.#declineCalls(take()));
  }

  #declineCalls(calls) {
    if (this.mode !== "live" || !calls.length) return;
    if (!this.answering) this.exempt = true;
    this.model.sendToolResults(calls.map(({ id, name }) => ({ id, name, response: { error: `Not done. ${NOT_HEARD}` } })));
  }

  /** `quiet`: from the caller's last sound to the answer. `held`: our part of that. */
  #noteWait() {
    const now = performance.now();
    const quiet = this.lastLoud && !this.exempt ? Math.round(now - this.lastLoud) : null;
    const held = this.heldSince ? Math.round(now - this.heldSince) : 0;
    this.heldSince = null;
    if (quiet !== null && this.turns.length < 40) this.turns.push({ quiet, held });
  }

  #answered() {
    this.answering = false;
    // Late pieces of the last question must not vouch for the next one.
    this.checked = false;
    this.recent += " ";
    this.#saveLines();
    // `exempt` means we asked for one more answer, such as a goodbye.
    if (this.endAfterAnswer && !this.toolsRunning && !this.exempt) this.#hangUpWhenQuiet("completed");
  }

  #interrupted() {
    this.player.clear();
    this.#stopHolding();
    this.held = [];
    this.heldSince = null;
    this.impatient = false;
    this.waitingCalls = []; // Google takes them back too
    this.heardTurn = false;
    this.dropping = false;
    this.answering = false;
    this.interruptions = (this.interruptions ?? 0) + 1;
    // The caller's words so far belong to what they are saying now.
    this.#keepLine("ai");
    this.#sendLines();
  }

  async #useTools(calls) {
    this.toolsRunning = (this.toolsRunning ?? 0) + 1;
    const results = [];
    for (const { id, name, args } of calls) {
      const reply = await this.#report({ type: "tool", name, args: args ?? {} });
      if (reply.endCall) this.endAfterAnswer = true;
      const response = reply.result ?? { error: reply.unreachable ? "That did not work. Offer to pass it to the team." : reply.error };
      results.push({ id, name, response });
    }
    this.toolsRunning -= 1;
    if (this.mode !== "live") return;
    if (!this.answering) this.exempt = true;
    if (this.endAfterAnswer) this.#after(GOODBYE_MS, () => this.end("completed"));
    this.model.sendToolResults(results);
  }

  async #hangUpWhenQuiet(reason) {
    await this.player.drained();
    if (this.mode === "live") await this.end(reason);
  }

  /** Stop the model at once, put a person on the chat, and say one fixed sentence. */
  async #medical() {
    this.mode = "fixed-line";
    this.#stopHolding();
    this.held = [];
    this.waitingCalls = [];
    this.player.clear();
    this.model.close();
    this.#saveLines();
    void this.#report({ type: "medical" });
    this.#after(FIXED_LINE_MS, () => this.end("medical"));

    // A new session that has never heard the question.
    try {
      const spoken = Promise.withResolvers();
      const reader = await this.openModel({
        instructions: READ_ALOUD,
        tools: [],
        on: {
          onAudio: (samples) => this.mode === "fixed-line" && this.player.push(samples),
          onTurnEnd: spoken.resolve,
          onClosed: spoken.resolve,
        },
      });
      this.model = reader;
      if (this.mode !== "fixed-line") return reader.close();
      reader.sendText(this.brief.fixedLine);
      await spoken.promise;
      await this.player.drained();
    } catch {
      // The same sentence also goes to the chat in writing.
    }
    await this.end("medical");
  }

  #keepLine(who) {
    const key = who === "caller" ? "callerText" : "aiText";
    const text = this[key].replace(/\s+/g, " ").trim();
    this[key] = "";
    if (text) (this.lines ??= []).push({ who, text, at: Date.now() });
  }

  #saveLines() {
    this.#keepLine("caller");
    this.#keepLine("ai");
    this.#sendLines();
  }

  #sendLines() {
    if (!this.lines?.length) return;
    const lines = this.lines;
    this.lines = [];
    void this.#report({ type: "lines", lines }).then((reply) => {
      if (reply.stop) void this.end("taken-over");
    });
  }
}
