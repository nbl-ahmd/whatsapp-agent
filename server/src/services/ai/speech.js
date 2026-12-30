import { setTimeout as wait } from "node:timers/promises";
import { ExternalServiceError } from "../../lib/errors.js";
import { encodeOggOpus } from "../../lib/oggOpus.js";
import { recordAiUsage } from "../billing/usage.js";

/**
 * Text to speech. Google only for now: its speech models work with the same key
 * as the chat model, and speak the languages our customers write in.
 */

const GOOGLE_HOST = "generativelanguage.googleapis.com";
const LITE = "gemini-3.8-flash-lite-tts";
const FULL = "gemini-3.8-flash-tts";

/** Who to ask, in order. Google recommends the full model for regional speech. */
const modelsFor = (text) => (/\p{Script=Malayalam}/u.test(text) ? [FULL, LITE] : [LITE, FULL]);
/**
 * Chosen by ear with a Malayalam speaker. The Kozhikode voice sounds natural as
 * it is; the general one turns into an excited narrator unless it is calmed.
 */
const MALAYALAM_VOICE = {
  voice: "ml-in-podcaster-1",
  style: "casual, warm and friendly, like chatting on the phone, not a newsreader",
};
const GENERAL_VOICE = {
  voice: "Kore",
  style: "calm, low energy, relaxed and quiet, like a private voice note to one person",
};

export const voiceFor = (text) => (/\p{Script=Malayalam}/u.test(text) ? MALAYALAM_VOICE : GENERAL_VOICE);
const SAMPLE_RATE = 24_000;
const ROUNDS = 2;
const PAUSE_MS = 2_000;
// The customer is waiting, so all the attempts together get this long.
const TOTAL_MS = 25_000;
const ATTEMPT_MS = 8_000;

export function canSpeak(config) {
  return Boolean(config?.ready) && URL.canParse(config.baseUrl) && new URL(config.baseUrl).hostname === GOOGLE_HOST;
}

/** One request to a speech model. @returns {Promise<Buffer>} 16-bit mono PCM at 24 kHz. */
export async function requestSpeech({ text, config, model, timeoutMs }) {
  const { voice, style } = voiceFor(text);
  const response = await fetch(`https://${GOOGLE_HOST}/v1beta/interactions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": config.apiKey },
    body: JSON.stringify({
      model,
      input: [
        {
          type: "user_input",
          content: [
            { type: "text", text, annotations: [{ type: "speech_metadata", style }] },
          ],
        },
      ],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: SAMPLE_RATE },
      generation_config: { speech_config: [{ voice }] },
      // Google would otherwise keep a copy of the customer's answer.
      store: false,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = (Array.isArray(data) ? data[0] : data)?.error?.message;
    throw new ExternalServiceError(detail || `Speech failed (${response.status})`, { status: response.status });
  }
  const audio = (data?.steps ?? [])
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content ?? [])
    .findLast((part) => part.type === "audio" && part.data);
  if (!audio) throw new ExternalServiceError("The speech service returned no audio");
  const pcm = Buffer.from(audio.data, "base64");
  await recordAiUsage({
    config,
    kind: "speak",
    model,
    // Close enough for the cheap side; the audio is 25 tokens a second.
    inputTokens: Math.ceil(text.length / 2),
    outputTokens: Math.ceil((pcm.length / 2 / SAMPLE_RATE) * 25),
  });
  return pcm;
}

/**
 * Google's speech models are often briefly overloaded, so a busy one is not the
 * end: try the spare, pause, and go round once more.
 *
 * @returns {Promise<Buffer>} An Ogg Opus file.
 */
export async function speak({ text, config }) {
  const deadline = Date.now() + TOTAL_MS;
  let models = modelsFor(text);
  let failure;
  for (let round = 0; round < ROUNDS && models.length; round += 1) {
    if (round) await wait(PAUSE_MS);
    for (const model of models) {
      const timeoutMs = Math.min(ATTEMPT_MS, deadline - Date.now());
      if (timeoutMs <= 0) throw failure;
      try {
        return await encodeOggOpus(await requestSpeech({ text, config, model, timeoutMs }), SAMPLE_RATE);
      } catch (error) {
        failure = error;
        const status = error.details?.status;
        // A wrong key or a rejected request will not get better.
        if (status >= 400 && status < 500 && status !== 429) throw error;
        // This model's allowance is used up; the other has its own.
        if (status === 429) models = models.filter((other) => other !== model);
      }
    }
  }
  throw failure;
}
