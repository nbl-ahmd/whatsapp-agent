import assert from "node:assert/strict";
import { test } from "node:test";

const { chatCompletion } = await import("../src/services/ai/provider.js");

const config = { provider: "openai", apiKey: "key", baseUrl: "https://ai.example", model: "m" };
const ok = () => Response.json({ choices: [{ message: { content: "hi" } }] });
const failing = (status) => Response.json({ error: { message: `failed ${status}` } }, { status });

function provider(...replies) {
  const calls = [];
  return {
    calls,
    fetchImpl: async () => {
      calls.push(1);
      return replies[calls.length - 1]();
    },
  };
}

const ask = (fetchImpl) =>
  chatCompletion({ messages: [{ role: "user", content: "q" }], config, fetchImpl });

test("a passing provider error is retried once", async () => {
  const busy = provider(() => failing(503), ok);
  assert.equal((await ask(busy.fetchImpl)).text, "hi");
  assert.equal(busy.calls.length, 2);
});

test("a request the provider rejects is not retried", async () => {
  const bad = provider(() => failing(400), ok);
  await assert.rejects(ask(bad.fetchImpl), /failed 400/);
  assert.equal(bad.calls.length, 1);
});

test("two passing errors in a row give up", async () => {
  const down = provider(() => failing(429), () => failing(429));
  await assert.rejects(ask(down.fetchImpl), /failed 429/);
  assert.equal(down.calls.length, 2);
});

test("a reply that only calls a tool, is cut off or is empty is still an answer", async () => {
  const reply = async (message) => (await ask(async () => Response.json({ choices: [{ message }] }))).toolCalls.length;
  const call = (args) => ({ content: null, tool_calls: [{ id: "1", function: { name: "ping", arguments: args } }] });
  assert.equal(await reply(call("{}")), 1);
  assert.equal(await reply(call('{"a": "b')), 1);
  assert.equal(await reply({}), 0);
});

test("GPT-6 models on OpenAI get the fields they accept; everyone else keeps the classic ones", async () => {
  const sent = async (baseUrl, model) => {
    let body;
    await chatCompletion({
      messages: [{ role: "user", content: "q" }],
      tools: [{ name: "ping" }],
      maxTokens: 50,
      temperature: 0.7,
      config: { ...config, baseUrl, model },
      fetchImpl: async (url, init) => {
        body = JSON.parse(init.body);
        return ok();
      },
    });
    return body;
  };

  const luna = await sent("https://api.openai.com/v1", "gpt-6-luna");
  assert.equal(luna.reasoning_effort, "none");
  assert.equal(luna.max_completion_tokens, 50);
  assert.ok(!("max_tokens" in luna) && !("temperature" in luna));

  for (const [baseUrl, model] of [
    ["https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.5-flash-lite"],
    ["https://api.openai.com/v1", "gpt-4o-mini"],
    ["https://other.example/v1", "gpt-6-luna"],
  ]) {
    const body = await sent(baseUrl, model);
    assert.equal(body.max_tokens, 50);
    assert.equal(body.temperature, 0.7);
    assert.ok(!("reasoning_effort" in body));
  }
});

const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai";
const timeout = () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};

/** What was sent, and what came of it, for a list of answers. */
async function talk({ model = "m", baseUrl = config.baseUrl, answers = [ok], ...options }) {
  const sent = [];
  const result = await chatCompletion({
    messages: [{ role: "user", content: "q" }],
    maxTokens: 50,
    temperature: 0.7,
    config: { ...config, baseUrl, model, ...options.config },
    retrySlow: options.retrySlow,
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body));
      return answers[sent.length - 1]();
    },
  }).catch((error) => ({ error }));
  return { sent, ...result };
}

test("Gemini models that think hard by default are told to be quick, with room left for the answer", async () => {
  for (const model of ["gemini-helium", "models/gemini-helium", "gemini-4-neon", "gemini-3.8-flash"]) {
    const [body] = (await talk({ baseUrl: GOOGLE, model })).sent;
    assert.equal(body.reasoning_effort, "low", model);
    assert.ok(body.max_tokens > 4000, model);
  }
  for (const model of ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]) {
    const [body] = (await talk({ baseUrl: GOOGLE, model })).sent;
    assert.ok(!("reasoning_effort" in body), model);
    assert.equal(body.max_tokens, 50, model);
  }
});

test("a field a new model refuses is changed, and the question asked again", async () => {
  const refuse = (message) => () => Response.json({ error: { message } }, { status: 400 });
  const { text, sent } = await talk({
    answers: [
      refuse("Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead."),
      refuse("Unsupported value: 'temperature' does not support 0.7 with this model."),
      ok,
    ],
  });
  assert.equal(text, "hi");
  assert.equal(sent[2].max_completion_tokens, 50);
  assert.ok(!("max_tokens" in sent[2]) && !("temperature" in sent[2]));

  const effort = await talk({ baseUrl: GOOGLE, model: "gemini-9", answers: [refuse("Thinking level is not supported"), ok] });
  assert.equal(effort.text, "hi");
  assert.ok(!("reasoning_effort" in effort.sent[1]));
});

test("a slow model is named in plain words, and a watched test does not wait twice", async () => {
  const watched = await talk({ model: "gemini-helium", answers: [timeout], retrySlow: false });
  assert.match(watched.error.message, /"gemini-helium" took too long to answer/);
  assert.equal(watched.error.statusCode, 502);
  assert.equal(watched.sent.length, 1);

  const chat = await talk({ answers: [timeout, ok] });
  assert.equal(chat.text, "hi");

  // The answer can also stop half way.
  const half = { ok: true, status: 200, text: async () => timeout() };
  const stopped = await talk({ answers: [() => half], retrySlow: false });
  assert.match(stopped.error.message, /took too long/);
});

test("every refusal says what to do, and nothing technical", async () => {
  const say = async (status, message, extra = {}) => {
    const answer = () => Response.json([{ error: { message } }], { status });
    return (await talk({ answers: [answer, answer], ...extra })).error.message;
  };
  assert.match(await say(400, "API key not valid. Please pass a valid API key."), /did not accept your key/);
  assert.match(await say(401, "Incorrect API key provided"), /did not accept your key/);
  assert.match(await say(404, "models/m is not found"), /"m" was not found/);
  assert.match(await say(402, "no credit"), /no credit left/);
  assert.match(await say(429, "Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: m"), /"m" does not work with a free key/);
  assert.match(await say(429, "Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, model: m"), /reached its limit/);
  // This used to be read as a wrong model name.
  assert.match(await say(503, "The model is overloaded."), /too busy right now/);
  const network = await talk({ answers: [() => { throw new TypeError("fetch failed"); }, () => { throw new TypeError("fetch failed"); }] });
  assert.match(network.error.message, /could not reach the AI service/);
  assert.doesNotMatch(network.error.message, /fetch failed/);
  const page = await talk({ answers: [() => new Response("<html>")] });
  assert.match(page.error.message, /did not answer like an AI service/);
  const wrong = await talk({ answers: [() => new Response("<html>", { status: 405 })] });
  assert.match(wrong.error.message, /did not answer like an AI service/);

  // On our key, a client is not told about our bill.
  const ours = await say(429, "You exceeded your quota", { config: { modelFixed: true } });
  assert.match(ours, /write to us/);
  assert.doesNotMatch(ours, /quota|billing/);
});

test("Gemini's signature on a tool call is kept, or its next step is refused", async () => {
  const extra = { google: { thought_signature: "abc" } };
  const call = { id: "1", type: "function", extra_content: extra, function: { name: "ping", arguments: "{}" } };
  const { toolCalls } = await talk({ answers: [() => Response.json({ choices: [{ message: { tool_calls: [call] } }] })] });
  assert.deepEqual(toolCalls[0].extraContent, extra);
});
