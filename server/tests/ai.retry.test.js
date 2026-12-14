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
