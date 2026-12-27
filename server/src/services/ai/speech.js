import { ExternalServiceError } from "../../lib/errors.js";
import { encodeOggOpus } from "../../lib/oggOpus.js";

/**
 * Text to speech. Google only for now: its speech models work with the same key
 * as the chat model, and speak the languages our customers write in.
 */

const GOOGLE_HOST = "generativelanguage.googleapis.com";
const MODEL = "gemini-3.8-flash-lite-tts";
const VOICE = "Kore";
const SAMPLE_RATE = 24_000;
const TIMEOUT_MS = 45_000;

export function canSpeak(config) {
  return Boolean(config?.ready) && URL.canParse(config.baseUrl) && new URL(config.baseUrl).hostname === GOOGLE_HOST;
}

/** @returns {Promise<Buffer>} An Ogg Opus file. */
export async function speak({ text, config }) {
  const response = await fetch(`https://${GOOGLE_HOST}/v1beta/interactions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": config.apiKey },
    body: JSON.stringify({
      model: MODEL,
      input: [
        {
          type: "user_input",
          content: [
            { type: "text", text, annotations: [{ type: "speech_metadata", style: "warm and friendly" }] },
          ],
        },
      ],
      response_format: { type: "audio", mime_type: "audio/l16", sample_rate: SAMPLE_RATE },
      generation_config: { speech_config: [{ voice: VOICE }] },
      // Google would otherwise keep a copy of the customer's answer.
      store: false,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = (Array.isArray(data) ? data[0] : data)?.error?.message;
    throw new ExternalServiceError(detail || `Speech failed (${response.status})`);
  }
  const audio = (data?.steps ?? [])
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content ?? [])
    .findLast((part) => part.type === "audio" && part.data);
  if (!audio) throw new ExternalServiceError("The speech service returned no audio");
  return encodeOggOpus(Buffer.from(audio.data, "base64"), SAMPLE_RATE);
}
