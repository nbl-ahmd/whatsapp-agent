import test from "node:test";
import assert from "node:assert/strict";
import { Player, toMono16k } from "../src/audio.js";
import { Call } from "../src/call.js";
import { setupMessage } from "../src/gemini-live.js";
import { createMediaServer } from "../src/server.js";
import { until, wait } from "./helpers.js";

const NO_DATABASE = process.env.DATABASE_URL ? false : "needs DATABASE_URL";
const SOUND = Int16Array.from({ length: 240 }, () => 5_000);

/** A call with both ends replaced by plain objects. */
async function liveCall({ holdMs = 60, settleMs = 30, patienceMs = 80, strict = true, reply = () => ({}) } = {}) {
  const models = [];
  const reports = [];
  const played = [];
  const call = new Call({
    id: "c1",
    holdMs,
    settleMs,
    patienceMs,
    brief: { strict, instructions: "i", tools: [], greeting: "GREET", fixedLine: "FIXED", screen: [{ source: "\\bparacetamol\\b", flags: "i" }] },
    report: async (event) => (reports.push(event), reply(event)),
    answer: async () => ({ sdp: "ANSWER", play: (samples) => samples.some(Boolean) && played.push(samples), close() {} }),
    openModel: async ({ on, instructions }) => {
      const model = { on, instructions, texts: [], audio: 0, results: [], closed: false };
      model.sendText = (text) => model.texts.push(text);
      model.sendAudio = () => (model.audio += 1);
      model.sendToolResults = (results) => model.results.push(...results);
      model.close = () => (model.closed = true);
      models.push(model);
      return model;
    },
  });
  assert.equal(await call.prepare("OFFER"), "ANSWER");
  call.start();
  const [model] = models;
  model.on.onAudio(SOUND);
  model.on.onTurnEnd();
  await until(() => played.length, "the greeting");
  await until(() => !call.player.chunks.length, "the greeting to finish");
  played.length = 0;
  return { call, model, models, reports, played };
}

test("strict: an answer is held until the caller's words have been checked", async (t) => {
  const { call, model, played } = await liveCall({ holdMs: 5_000 });
  t.after(() => call.end("test"));
  assert.deepEqual(model.texts, ["GREET"]);
  model.on.onAudio(SOUND);
  await wait(60);
  assert.equal(played.length, 0);
  model.on.onCallerText("Is Friday free?");
  await until(() => played.length, "the held answer");
});

test("strict: a question that arrives in slow pieces is checked whole before it is answered", async () => {
  const { model, played, reports } = await liveCall({ holdMs: 5_000, settleMs: 150 });
  model.on.onCallerText("Can my son take ");
  model.on.onAudio(SOUND);
  await wait(100);
  model.on.onCallerText("some ");
  await wait(100);
  model.on.onCallerText("paracetamol?");
  await wait(60);
  assert.equal(played.length, 0);
  assert.ok(reports.some(({ type }) => type === "medical"));
});

test("a late piece of one question does not vouch for the next", async (t) => {
  const { call, model, played } = await liveCall({ holdMs: 5_000 });
  t.after(() => call.end("test"));
  model.on.onCallerText("Is Friday");
  model.on.onAudio(SOUND);
  await until(() => played.length, "the first answer");
  model.on.onCallerText(" free?");
  model.on.onTurnEnd();
  await until(() => !call.player.chunks.length, "quiet");
  await wait(50);
  played.length = 0;
  model.on.onAudio(SOUND);
  await wait(80);
  assert.equal(played.length, 0);
});

test("after being interrupted, the next answer plays although the old one reports its end late", async (t) => {
  const { call, model, played } = await liveCall({ holdMs: 100 });
  t.after(() => call.end("test"));
  model.on.onCallerText("Hello");
  model.on.onAudio(SOUND);
  await until(() => played.length, "the first answer");
  model.on.onCallerText("Wait, how much?");
  model.on.onInterrupted();
  model.on.onTurnEnd();
  played.length = 0;
  model.on.onAudio(SOUND);
  await until(() => played.length, "the new answer");
  await wait(120);
  assert.deepEqual(model.texts, ["GREET"]);
});

test("a medical word split over pieces stops the answer, and a fresh session reads the fixed line", async () => {
  const { model, models, reports, played } = await liveCall();
  model.on.onCallerText("can I take para");
  await wait(40);
  model.on.onAudio(Int16Array.from({ length: 24_000 }, () => 5_000));
  await until(() => played.length, "the first sound");
  model.on.onCallerText("cetamol now");
  const before = played.length;
  assert.equal(model.closed, true);
  await wait(60);
  assert.ok(played.length <= before + 1);

  const reader = await until(() => models[1], "the reader");
  await until(() => reader.texts.length, "the line");
  assert.deepEqual(reader.texts, ["FIXED"]);
  reader.on.onTurnEnd();
  await until(() => reports.some(({ type }) => type === "ended"), "the hang-up");
  assert.deepEqual(reports.map(({ type }) => type).filter((type) => type !== "lines"), ["medical", "ended"]);
  assert.equal(reports.at(-1).reason, "medical");
});

test("strict: an answer to words that were never written down is thrown away, and we ask again", async (t) => {
  const { call, model, played, reports } = await liveCall();
  t.after(() => call.end("test"));
  model.on.onAudio(SOUND);
  await until(() => model.texts.length === 2, "the request to ask again");
  assert.match(model.texts[1], /could not be made out/);
  model.on.onAudio(SOUND);
  model.on.onTurnEnd();
  assert.equal(played.length, 0);
  model.on.onAudio(SOUND);
  await until(() => played.length, "the new question");
  model.on.onTurnEnd();

  // A tool asked for in the same way does not run either.
  model.on.onTools([{ id: "t1", name: "create_booking", args: {} }]);
  await until(() => model.results.length, "the refused tool");
  assert.match(model.results[0].response.error, /Not done/);
  assert.ok(!reports.some(({ type }) => type === "tool"));
});

test("speaking over the AI silences it, and the lines keep their order", async (t) => {
  const { call, model, reports } = await liveCall();
  t.after(() => call.end("test"));
  model.on.onCallerText("Hello");
  await wait(40);
  model.on.onAudio(Int16Array.from({ length: 48_000 }, () => 5_000));
  model.on.onAiText("We have cottages and");
  model.on.onCallerText("Wait, ");
  model.on.onInterrupted();
  assert.equal(call.player.chunks.length, 0);
  model.on.onTurnEnd();
  model.on.onCallerText("how much?");
  model.on.onAiText("Five thousand.");
  model.on.onTurnEnd();
  const lines = () => reports.flatMap((event) => event.lines ?? []).map(({ who, text }) => `${who}: ${text}`);
  await until(() => lines().length === 4, "the lines");
  assert.deepEqual(lines(), ["caller: Hello", "ai: We have cottages and", "caller: Wait, how much?", "ai: Five thousand."]);
});

test("after a hand-off it says goodbye and hangs up; a takeover ends it at once", async () => {
  const handed = await liveCall({ reply: ({ type }) => (type === "tool" ? { result: { ok: true }, endCall: true } : {}) });
  handed.model.on.onCallerText("A person please");
  handed.model.on.onTools([{ id: "t", name: "handoff_to_human", args: {} }]);
  await until(() => handed.model.results.length, "the tool result");
  handed.model.on.onAudio(SOUND);
  handed.model.on.onTurnEnd();
  await until(() => handed.reports.at(-1)?.type === "ended", "the hang-up");
  assert.equal(handed.reports.at(-1).reason, "completed");
  assert.ok(handed.played.length);

  const taken = await liveCall({ reply: ({ type }) => ({ stop: type === "lines" }) });
  taken.model.on.onCallerText("Hi");
  taken.model.on.onAudio(SOUND);
  taken.model.on.onTurnEnd();
  await until(() => taken.reports.at(-1)?.reason === "taken-over", "the end");
});

test("nothing is heard before the call is accepted, and an unaccepted call closes itself", async () => {
  let hear;
  let ended;
  const model = { sendAudio: () => assert.fail("sent too early"), sendText: () => {}, close() {} };
  const call = new Call({
    id: "c2",
    unansweredMs: 40,
    brief: { instructions: "i", tools: [], greeting: "g", fixedLine: "f" },
    report: async () => ({}),
    onEnd: (reason) => (ended = reason),
    answer: async ({ onAudio }) => ((hear = onAudio), { sdp: "a", play() {}, close() {} }),
    openModel: async () => model,
  });
  await call.prepare("o");
  for (let i = 0; i < 10; i += 1) hear(new Int16Array(160));
  await until(() => ended, "the end");
  assert.equal(ended, "never-accepted");
});

test("sound is converted and played at the speed of speech", async () => {
  assert.deepEqual([...toMono16k({ samples: Int16Array.of(1, 2, 3, 30, 30, 30), sampleRate: 48_000 })], [2, 30]);
  assert.deepEqual([...toMono16k({ samples: Int16Array.of(10, 20, 30, 40), sampleRate: 16_000, channelCount: 2 })], [15, 35]);
  let frames = 0;
  const player = new Player({ write: (frame) => (assert.equal(frame.length, 240), (frames += 1)) });
  player.start();
  await wait(500);
  player.stop();
  assert.ok(frames >= 44 && frames <= 51, `${frames} frames in 500 ms`);
});

test("every real tool is described the way Google accepts", { skip: NO_DATABASE }, async () => {
  const { listTools } = await import("../../src/services/tools/registry.js");
  const { setup } = setupMessage({ model: "m", instructions: "i", tools: listTools() });
  const check = (schema, where) => {
    assert.ok(!("additionalProperties" in schema), where);
    if (schema.type === "object") assert.ok(Object.keys(schema.properties ?? {}).length, `${where} has no fields`);
    for (const name of schema.required ?? []) assert.ok(schema.properties[name], `${where}.${name}`);
    for (const [name, value] of Object.entries(schema.properties ?? {})) check(value, `${where}.${name}`);
    if (schema.items) check(schema.items, `${where}[]`);
  };
  const tools = setup.tools[0].functionDeclarations;
  assert.ok(tools.some(({ name }) => name === "update_contact"));
  for (const { name, parameters } of tools) if (parameters) check(parameters, name);
});

test("a tool without inputs gets none", () => {
  const { setup } = setupMessage({
    model: "m",
    instructions: "i",
    tools: [
      { name: "a", description: "d", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
      { name: "b", description: "d", inputSchema: { type: "object", properties: { x: { type: "string" } }, required: ["x"], additionalProperties: false } },
    ],
  });
  const [a, b] = setup.tools[0].functionDeclarations;
  assert.equal(a.parameters, undefined);
  assert.deepEqual(b.parameters, { type: "object", properties: { x: { type: "string" } }, required: ["x"] });
  assert.equal(b.behavior, "BLOCKING");
});

test("the service refuses strangers and short secrets", async (t) => {
  const options = { apiUrl: "http://127.0.0.1:1", gemini: { apiKey: "k" } };
  assert.throws(() => createMediaServer({ ...options, secret: "short" }));
  const server = createMediaServer({ ...options, secret: "s".repeat(32) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${url}/health`)).status, 200);
  assert.equal((await fetch(`${url}/calls`, { method: "POST", body: "{}" })).status, 401);
  const authorization = `Bearer ${"s".repeat(32)}`;
  assert.equal((await fetch(`${url}/calls`, { method: "POST", body: "{}", headers: { authorization } })).status, 400);
  assert.equal((await fetch(`${url}/calls/x`, { method: "DELETE", headers: { authorization } })).status, 404);
});

const TOOL = { calls: [{ id: "t1", name: "book", args: {} }] };

test("an answer starts at once when the words are there, and after a moment when they are late", async (t) => {
  const { call, model, played } = await liveCall({ strict: false, holdMs: 5_000, settleMs: 1_000, patienceMs: 100 });
  t.after(() => call.end("test"));
  model.on.onCallerText("Is Friday free?");
  model.on.onAudio(SOUND);
  await wait(40);
  assert.ok(played.length, "no waiting when the words were checked");
  model.on.onTurnEnd();
  await until(() => !call.player.chunks.length, "quiet");
  played.length = 0;

  // The words come too late, or never: the answer is still heard, not thrown away.
  model.on.onAudio(SOUND);
  await wait(50);
  assert.equal(played.length, 0);
  await until(() => played.length, "the answer", 300);
  assert.deepEqual(model.texts, ["GREET"]);
});

test("a medical word that arrives late still cuts the answer off", async (t) => {
  const { call, model, models, reports, played } = await liveCall({ strict: false, patienceMs: 30 });
  t.after(() => call.end("test"));
  model.on.onAudio(Int16Array.from({ length: 48_000 }, () => 5_000));
  await until(() => played.length, "the first sound");
  model.on.onCallerText("how much paracetamol?");
  const before = played.length;
  await until(() => models[1]?.texts.length, "the fixed line");
  assert.ok(played.length <= before + 1);
  assert.equal(model.closed, true);
  assert.ok(reports.some(({ type }) => type === "medical"));
});

test("an action waits for the caller's words even when the answer did not", async (t) => {
  const { call, model, reports, played } = await liveCall({ strict: false, patienceMs: 20, holdMs: 400, settleMs: 40 });
  t.after(() => call.end("test"));
  const tools = () => reports.filter(({ type }) => type === "tool").length;
  model.on.onAudio(SOUND);
  model.on.onTools(TOOL.calls);
  await until(() => played.length, "the answer");
  await wait(60);
  assert.equal(tools(), 0);
  model.on.onCallerText("Yes, book it");
  assert.equal(tools(), 0);
  await until(tools, "the booking");
  model.on.onTurnEnd();

  // Words that never come: nothing is done, and the model is told so.
  model.results.length = 0;
  model.on.onAudio(SOUND);
  model.on.onTurnEnd();
  await wait(60);
  call.exempt = false;
  model.on.onAudio(SOUND);
  model.on.onTools(TOOL.calls);
  await until(() => model.results.length, "the refusal");
  assert.match(model.results[0].response.error, /Not done/);
  assert.equal(tools(), 1);

  // Interrupted before the words came: Google drops the action, so we do too.
  model.on.onTurnEnd();
  call.exempt = false;
  model.on.onAudio(SOUND);
  model.on.onTools(TOOL.calls);
  model.on.onInterrupted();
  model.on.onCallerText("No, wait");
  await wait(120);
  assert.equal(tools(), 1);
});

test("a model that refuses a setting is asked again without it", async (t) => {
  const { WebSocketServer } = await import("ws");
  const { openGeminiLive } = await import("../src/gemini-live.js");
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const setups = [];
  server.on("connection", (socket) =>
    socket.on("message", (data) => {
      const { setup } = JSON.parse(data);
      setups.push(setup);
      if (setup.generationConfig.speechConfig?.languageCode) socket.close(1007, "Unsupported language code");
      else socket.send(JSON.stringify({ setupComplete: {} }));
    }),
  );
  let closed = 0;
  const options = {
    url: `ws://127.0.0.1:${server.address().port}`, apiKey: "k", model: "fussy", voice: "Aoede", instructions: "i",
    speech: { language: "ml-IN", languages: ["ml-IN", "en-IN"], vocabulary: ["Heron Bay"] }, on: { onClosed: () => (closed += 1) },
  };
  (await openGeminiLive(options)).close();
  assert.equal(setups.length, 2);
  assert.deepEqual(setups[1].inputAudioTranscription, { languageCodes: ["ml-IN", "en-IN"], customVocabulary: ["Heron Bay"] });
  assert.equal(setups[1].realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity, "START_SENSITIVITY_LOW");
  assert.equal(closed, 0, "a refused try must not end the call");
  // Remembered, so the next call does not lose time finding out.
  (await openGeminiLive(options)).close();
  assert.equal(setups.length, 3);
});
