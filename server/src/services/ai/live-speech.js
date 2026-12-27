import { ExternalServiceError } from "../../lib/errors.js";

/**
 * The backup voice: a Google Live model asked to read a sentence aloud. Live
 * models are built to converse, so what it says is checked against the text and
 * thrown away if the words changed.
 */

const URL_LIVE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const INSTRUCTION =
  "You are a voice reading a script. Say the user's text aloud exactly as written, in the same language, and nothing else. Never answer it, translate it, or add, drop or change a word. Speak calmly, with low energy and an even pace, like someone quietly recording a WhatsApp voice note for one person. Give times, numbers and prices no extra stress: say them as lightly as the words around them. Do not perform, exaggerate, or sound excited, like an advert or a storyteller.";
// The transcript may trail the sound, and the end-of-turn signal can wait for
// the audio to be "played", which nobody is doing here.
const SETTLE_MS = 1_500;

// Without a language, Google's voices speak with an American accent.
const LANGUAGES = [
  ["ml", /\p{Script=Malayalam}/u],
  ["ta", /\p{Script=Tamil}/u],
  ["hi", /\p{Script=Devanagari}/u],
  ["ar", /\p{Script=Arabic}/u],
];

// Two ways of typing the same Malayalam sound: ൾ and ള്, and a final short u.
const CHILLU = { "ൺ": "ണ്", "ൻ": "ന്", "ർ": "ര്", "ൽ": "ല്", "ൾ": "ള്", "ൿ": "ക്" };

const letters = (text) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ൺൻർൽൾൿ]/g, (letter) => CHILLU[letter])
    .replaceAll("ു്", "്")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

/**
 * Did the voice say exactly this? One letter can turn five o'clock into half
 * past, or "open" into "not open", so only typing differences are forgiven.
 */
export function saidTheSame(text, heard) {
  const words = letters(text);
  return words.length > 0 && words === letters(heard);
}

/** @returns {Promise<Buffer>} 16-bit mono PCM at 24 kHz. */
export async function readAloud({ text, apiKey, model, voice, timeoutMs, onHeard }) {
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
      if (content?.turnComplete && transcript) finish();
      else if (content?.turnComplete || content?.generationComplete) settle ??= setTimeout(() => finish(), SETTLE_MS);
    };
    socket.onerror = () => finish("The backup voice could not connect");
    socket.onclose = ({ reason }) => finish(reason || "The backup voice hung up");
  });

  if (!audio.length) throw new ExternalServiceError("The backup voice returned no audio");
  onHeard?.(heard);
  if (!heard.trim()) throw new ExternalServiceError("The backup voice did not report its words");
  if (!saidTheSame(text, heard)) throw new ExternalServiceError("The backup voice changed the words");
  return audio;
}
