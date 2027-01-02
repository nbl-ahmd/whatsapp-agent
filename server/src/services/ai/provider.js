import { env } from "../../config/env.js";
import { ExternalServiceError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { assertPublicUrl } from "../../lib/publicUrl.js";
import { recordAiUsage } from "../billing/usage.js";
import { modelFor } from "./models.js";

/**
 * Provider-neutral chat completion interface.
 *
 * Two providers ship with the MVP:
 *  - "openai": any OpenAI-compatible `/chat/completions` endpoint (OpenAI,
 *    Azure OpenAI gateways, Groq, local llama.cpp, ...).
 *  - "mock": a deterministic local provider so the whole message -> automation ->
 *    AI -> reply loop can be exercised without an API key.
 *
 * Callers only see `{ text, toolCalls, provider, usage }`.
 */

const DEFAULT_TIMEOUT_MS = 30000;

function toOpenAiTools(tools) {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema ?? { type: "object", properties: {} },
    },
  }));
}

function envConfig() {
  return {
    provider: env.ai.provider,
    apiKey: env.ai.apiKey,
    baseUrl: env.ai.baseUrl,
    model: env.ai.model,
  };
}

const RETRY_DELAY_MS = 2000;

const GOOGLE_HOST = "generativelanguage.googleapis.com";
// Google counts a model's thinking inside the length limit.
const THINKING_ROOM = 4096;

/**
 * Most Gemini models think hard unless told otherwise, which can take longer
 * than anyone waits in a chat. The Lite ones already answer straight away.
 */
export const thinksFirst = (model) => /^(models\/)?gemini-(?!.*lite)/i.test(model ?? "");

/**
 * OpenAI's GPT-6 family names the length limit differently, accepts tools here
 * only with reasoning off, and may refuse a temperature. Every other service
 * and model keeps the classic fields.
 */
function samplingFields({ baseUrl, model, temperature, maxTokens }) {
  const host = URL.canParse(baseUrl) ? new URL(baseUrl).hostname : "";
  if (host === "api.openai.com" && /^gpt-6/.test(model ?? "")) {
    return { reasoning_effort: "none", ...(maxTokens ? { max_completion_tokens: maxTokens } : {}) };
  }
  if (host === GOOGLE_HOST && thinksFirst(model)) {
    return { reasoning_effort: "low", ...(maxTokens ? { max_tokens: maxTokens + THINKING_ROOM } : {}) };
  }
  return { temperature: temperature ?? 0.3, ...(maxTokens ? { max_tokens: maxTokens } : {}) };
}

/**
 * New models keep dropping or renaming these three fields. When one is refused,
 * change it and ask again, so a model we have never seen still works.
 * @returns {object|null} The body to try instead.
 */
function withoutRefusedField(body, message = "") {
  const next = { ...body };
  if (body.max_tokens !== undefined && /max_tokens/i.test(message) && /max_completion_tokens/i.test(message)) {
    next.max_completion_tokens = body.max_tokens;
    delete next.max_tokens;
  } else if (body.temperature !== undefined && /temperature/i.test(message)) {
    delete next.temperature;
  } else if (body.reasoning_effort !== undefined && /reasoning|thinking/i.test(message)) {
    delete next.reasoning_effort;
  } else {
    return null;
  }
  return next;
}

/**
 * What went wrong and what to do, for the person who set up the AI. On our own
 * key the reason is ours to fix, so the business is not told to check a bill.
 */
function aiProblem({ status, reason, detail, model, ours }) {
  logger.warn("AI request failed", { status: status ?? reason, model, detail });
  const said = detail ? ` The service said: ${detail}` : "";
  let message;
  if (reason === "timeout") {
    message = `The model "${model}" took too long to answer. Try again in a minute, or choose a faster model.`;
  } else if (reason) {
    message = "We could not reach the AI service. Check its address and try again in a minute.";
  } else if (status === 401 || status === 403 || /api.?key/i.test(detail ?? "")) {
    message = `The AI service did not accept your key. Copy the whole key again. A new key can take a minute to work.${said}`;
  } else if (status === 404) {
    message = `The model "${model}" was not found. Check the name, or use the one we suggest.${said}`;
  } else if (status === 429 && /limit: 0(?![.\d])/.test(detail ?? "")) {
    // How Google says a model is not part of the free tier.
    message = `The model "${model}" does not work with a free key. Use the model we suggest, or turn on billing at Google.`;
  } else if (status === 402 || status === 429) {
    message = `Your AI account has reached its limit or has no credit left. Check its billing page, or try again later.${said}`;
  } else if (status >= 500) {
    message = `The AI service is too busy right now. Try again in a few minutes, or choose another model.${said}`;
  } else {
    message = detail ? `The AI service refused the request. It said: ${detail}` : `The AI service refused the request (${status}).`;
  }
  return new ExternalServiceError(
    ours ? "The AI is not answering right now. Try again in a few minutes. If it goes on, write to us." : message,
    { reason: reason ?? null, status: status ?? null },
  );
}

async function openAiCompletion({
  messages,
  tools,
  model,
  temperature,
  maxTokens,
  fetchImpl,
  config,
  toolChoice = "auto",
  retrySlow = true,
}) {
  const ai = config ?? envConfig();
  if (!ai.apiKey) throw new ExternalServiceError("No AI API key configured. Add one in Settings → AI provider.");
  // Checked on every call: a name can point somewhere else after it was saved.
  if (ai.source?.baseUrl === "settings") await assertPublicUrl(ai.baseUrl, "AI base URL");

  let body = {
    model: model || ai.model,
    messages,
    ...samplingFields({ baseUrl: ai.baseUrl, model: model || ai.model, temperature, maxTokens }),
    ...(tools?.length ? { tools: toOpenAiTools(tools), tool_choice: toolChoice } : {}),
  };

  // Reading the answer can time out too, so it belongs to the request.
  const request = async () => {
    try {
      const response = await (fetchImpl ?? fetch)(`${ai.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ai.apiKey}`,
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      const text = await response.text();
      try {
        const data = text ? JSON.parse(text) : {};
        // Google's OpenAI-compatible endpoint wraps errors in an array.
        const problem = (Array.isArray(data) ? data[0] : data)?.error;
        return { ok: response.ok, status: response.status, data, detail: problem?.message ?? (typeof problem === "string" ? problem : undefined) };
      } catch {
        return { ok: false, status: response.status, unreadable: true };
      }
    } catch (error) {
      return { ok: false, reason: error?.name === "TimeoutError" ? "timeout" : "network" };
    }
  };

  // A passing provider error must not hand the chat to a person, so try once more.
  let answer = await request();
  for (let change = 0; answer.status === 400 && change < 3; change += 1) {
    const next = withoutRefusedField(body, answer.detail);
    if (!next) break;
    body = next;
    answer = await request();
  }
  const passing = answer.reason || answer.status === 429 || answer.status >= 500;
  if (passing && (retrySlow || answer.reason !== "timeout")) {
    logger.warn("AI request failed; retrying once", { status: answer.status ?? answer.reason });
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    answer = await request();
  }
  if (answer.unreadable && answer.status < 500) {
    throw new ExternalServiceError("That address did not answer like an AI service. Check it in Settings → AI provider.");
  }
  if (!answer.ok) throw aiProblem({ ...answer, model: body.model, ours: ai.modelFixed });
  const { data } = answer;

  const message = data?.choices?.[0]?.message ?? {};
  await recordAiUsage({
    config: ai,
    kind: "chat",
    model: body.model,
    inputTokens: data?.usage?.prompt_tokens,
    // The total also holds any thinking, which is billed as output.
    outputTokens: data?.usage?.total_tokens
      ? data.usage.total_tokens - (data.usage.prompt_tokens ?? 0)
      : data?.usage?.completion_tokens,
  });

  return {
    provider: "openai",
    text: typeof message.content === "string" ? message.content.trim() : "",
    toolCalls: (message.tool_calls ?? []).map((call) => ({
      id: call.id,
      name: call.function?.name,
      arguments: parseArguments(call.function?.arguments),
      // Gemini puts a thought signature here and rejects the next turn without it.
      ...(call.extra_content ? { extraContent: call.extra_content } : {}),
    })),
    finishReason: data?.choices?.[0]?.finish_reason ?? null,
    usage: data?.usage ?? null,
    raw: message,
  };
}

function parseArguments(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

/**
 * Deterministic stand-in for a real model. It follows the same contract, so the
 * agent loop, tool execution and logging are all exercised for real.
 */
async function mockCompletion({ messages, tools = [] }) {
  const available = new Set(tools.map((tool) => tool.name));
  const last = [...messages].reverse()[0];
  const userText =
    [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
  const toolMessages = messages.filter((message) => message.role === "tool");

  // 1. Look the contact up once, so tool calling is visible in the run log.
  if (available.has("get_contact") && toolMessages.length === 0 && last?.role === "user") {
    return {
      provider: "mock",
      text: "",
      toolCalls: [{ id: `mock_${Date.now()}`, name: "get_contact", arguments: {} }],
      usage: null,
    };
  }

  // 2. Anything sensitive or explicitly human goes to a teammate.
  if (
    available.has("handoff_to_human") &&
    !toolMessages.some((message) => message.name === "handoff_to_human") &&
    /\b(human|agent|person|refund|manager|complaint)\b/i.test(userText)
  ) {
    return {
      provider: "mock",
      text: "",
      toolCalls: [
        {
          id: `mock_${Date.now()}`,
          name: "handoff_to_human",
          arguments: { reason: "Mock provider matched a handoff keyword" },
        },
      ],
      usage: null,
    };
  }

  const contact = toolMessages.find((message) => message.name === "get_contact");
  const contactName = contact?.content ? safeName(contact.content) : null;
  const trimmed = String(userText).trim().slice(0, 140);

  return {
    provider: "mock",
    text: [
      contactName ? `Hi ${contactName}!` : "Hi!",
      trimmed ? `You wrote: "${trimmed}".` : "",
      "This reply came from the built-in mock AI provider, so no model was called.",
      "Add an API key in Settings → AI provider to use a real model.",
    ]
      .filter(Boolean)
      .join(" "),
    toolCalls: [],
    usage: null,
  };
}

function safeName(content) {
  try {
    const parsed = typeof content === "string" ? JSON.parse(content) : content;
    return parsed?.name ?? null;
  } catch {
    return null;
  }
}

export async function chatCompletion({
  messages,
  tools = [],
  model,
  temperature,
  maxTokens,
  fetchImpl,
  config,
  toolChoice,
  retrySlow,
}) {
  const ai = config ?? envConfig();

  if (ai.provider === "mock") {
    logger.debug("Using mock AI provider");
    return mockCompletion({ messages, tools });
  }

  return openAiCompletion({
    messages,
    tools,
    model: modelFor(model, ai),
    temperature,
    maxTokens,
    fetchImpl,
    config: ai,
    toolChoice,
    retrySlow,
  });
}

export function activeProvider() {
  return env.ai.provider;
}
