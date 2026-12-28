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
