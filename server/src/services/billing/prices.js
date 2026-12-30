/**
 * What our AI models cost us, in US dollars per million tokens. Read from
 * Google's price page on 30 December 2026; check it again when changing a model.
 * An unknown model has no cost, which the operator sees as "unknown".
 */
const RISE = Date.UTC(2027, 0, 1);

const MODEL_PRICES = {
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.8-flash-lite-tts": { input: 0.5, output: 6, from2027: { input: 1, output: 12 } },
  "gemini-3.8-flash-tts": { input: 0.5, output: 9, from2027: { input: 1, output: 18 } },
};

/** Estimated cost in millionths of a dollar, or null when it cannot be known. */
export function estimateCost({ model, inputTokens, outputTokens, at = Date.now() }) {
  const listed = MODEL_PRICES[String(model).replace(/^models\//, "")];
  if (!listed || inputTokens == null || outputTokens == null) return null;
  const price = at >= RISE && listed.from2027 ? listed.from2027 : listed;
  return Math.round(inputTokens * price.input + outputTokens * price.output);
}
