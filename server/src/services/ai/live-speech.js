import { ExternalServiceError } from "../../lib/errors.js";

/**
 * The backup voice: a Google Live model asked to read a sentence aloud. Live
 * models are built to converse, so what it says is checked against the text and
 * thrown away if the words changed.
 */

const URL_LIVE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const INSTRUCTION =
  "You are a voice reading a script. Say the user's text aloud exactly as written, in the same language, and nothing else. Never answer it, translate it, or add, drop or change a word. Sound relaxed and friendly, like a person on the phone, not a newsreader.";
// The transcript may trail the sound, and the end-of-turn signal can wait for
// the audio to be "played", which nobody is doing here.
const SETTLE_MS = 1_500;
const SAME_WORDS = 0.8;

// Without a language, Google's voices speak with an American accent.
const LANGUAGES = [
  ["ml", /\p{Script=Malayalam}/u],
  ["ta", /\p{Script=Tamil}/u],
  ["hi", /\p{Script=Devanagari}/u],
  ["ar", /\p{Script=Arabic}/u],
];

const letters = (text) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
const numbers = (text) => (text.match(/\d+/g) ?? []).join(" ");

function pairs(text) {
  const counts = new Map();
  for (let at = 0; at < text.length - 1; at += 1) {
    const pair = text.slice(at, at + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

/** Did the voice say this text? Spelling may differ a little; figures may not. */
export function saidTheSame(text, heard) {
  if (numbers(text) !== numbers(heard)) return false;
  const [a, b] = [letters(text), letters(heard)];
  if (a === b) return a.length > 0;
  const [left, right] = [pairs(a), pairs(b)];
  let shared = 0;
  for (const [pair, count] of left) shared += Math.min(count, right.get(pair) ?? 0);
  return (2 * shared) / (a.length + b.length - 2) >= SAME_WORDS;
}

/** @returns {Promise<Buffer>} 16-bit mono PCM at 24 kHz. */
export async function readAloud({ text, apiKey, model, voice, timeoutMs }) {
  if (typeof WebSocket === "undefined") throw new ExternalServiceError("The backup voice needs Node 22 or newer");
  const languageCode = LANGUAGES.find(([, script]) => script.test(text))?.[0];

  const { audio, heard } = await new Promise((resolve, reject) => {
    // Node's WebSocket takes headers, which keeps the key out of the address.
    const socket = new WebSocket(URL_LIVE, { headers: { "x-goog-api-key": apiKey } });
    socket.binaryType = "arraybuffer";
    const sound = [];
    let transcript = "";
    let settle;

    const finish = (error) => {
      clearTimeout(limit);
      clearTimeout(settle);
      socket.close();
      if (error) reject(new ExternalServiceError(error));
      else resolve({ audio: Buffer.concat(sound), heard: transcript });
    };
    const limit = setTimeout(() => finish("The backup voice took too long"), timeoutMs);
    const send = (message) => socket.send(JSON.stringify(message));

    socket.onopen = () =>
      send({
        setup: {
          model: `models/${model}`,
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
              ...(languageCode ? { languageCode } : {}),
            },
          },
          systemInstruction: { parts: [{ text: INSTRUCTION }] },
          outputAudioTranscription: {},
        },
      });
    socket.onmessage = ({ data }) => {
      let message;
      try {
        message = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
      } catch {
        finish("The backup voice sent something unreadable");
        return;
      }
      if (message.setupComplete) {
        send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
      }
      const content = message.serverContent;
      for (const part of content?.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) sound.push(Buffer.from(part.inlineData.data, "base64"));
      }
      transcript += content?.outputTranscription?.text ?? "";
      if (content?.turnComplete) finish();
      else if (content?.generationComplete) settle ??= setTimeout(() => finish(), SETTLE_MS);
    };
    socket.onerror = () => finish("The backup voice could not connect");
    socket.onclose = ({ reason }) => finish(reason || "The backup voice hung up");
  });

  if (!audio.length) throw new ExternalServiceError("The backup voice returned no audio");
  if (!saidTheSame(text, heard)) throw new ExternalServiceError("The backup voice changed the words");
  return audio;
}
