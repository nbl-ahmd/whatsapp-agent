import { fromBase64, toBase64 } from "./audio.js";

/**
 * Speech-to-speech over the Gemini Live WebSocket. The only file that knows
 * Google's message format; another provider needs the same small interface.
 */

const CONNECT_MS = 10_000;

const isEmptyObject = (schema) => schema?.type === "object" && !Object.keys(schema.properties ?? {}).length;

/** Google's schema type has no `additionalProperties`, and refuses objects without fields. */
function schemaFor({ additionalProperties: _unsupported, properties, required, items, ...rest }) {
  const kept = Object.entries(properties ?? {}).filter(([, value]) => !isEmptyObject(value));
  const names = new Set(kept.map(([name]) => name));
  const needed = (required ?? []).filter((name) => names.has(name));
  return {
    ...rest,
    ...(properties ? { properties: Object.fromEntries(kept.map(([name, value]) => [name, schemaFor(value)])) } : {}),
    ...(needed.length ? { required: needed } : {}),
    ...(items ? { items: schemaFor(items) } : {}),
  };
}

/**
 * How Google decides that the caller started or stopped talking, and which
 * languages to expect. Values proven in our phone receptionist (KeralAI): a
 * noise does not cut the AI off, and a third of a second of quiet ends a turn.
 */
const TURN_TAKING = {
  automaticActivityDetection: {
    startOfSpeechSensitivity: "START_SENSITIVITY_LOW",
    endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
    prefixPaddingMs: 200,
    silenceDurationMs: 350,
  },
  activityHandling: "START_OF_ACTIVITY_INTERRUPTS",
  turnCoverage: "TURN_INCLUDES_ONLY_ACTIVITY",
};

/**
 * @param {object} speech { language, languages, vocabulary }: the voice's
 *   language, the ones callers may use, and names to recognise
 * @param {number} level 0 sends everything; 1 leaves out the voice's language;
 *   2 also leaves out all tuning. For a model that refuses a field.
 */
export function setupMessage({ model, voice, instructions, tools = [], speech = {}, level = 0 }) {
  const language = level < 1 ? speech.language : null;
  const speechConfig = {
    ...(voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } : {}),
    // Left out, Google speaks every language with an American accent.
    ...(language ? { languageCode: language } : {}),
  };
  const tuned = level < 2;
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        ...(Object.keys(speechConfig).length ? { speechConfig } : {}),
      },
      systemInstruction: { parts: [{ text: instructions }] },
      ...(tools.length
        ? {
            tools: [
              {
                functionDeclarations: tools.map(({ name, description, inputSchema }) => ({
                  name,
                  description,
                  // Wait for the answer, so it never talks about a booking not yet made.
                  behavior: "BLOCKING",
                  ...(inputSchema && !isEmptyObject(inputSchema) ? { parameters: schemaFor(inputSchema) } : {}),
                })),
              },
            ],
          }
        : {}),
      inputAudioTranscription: tuned
        ? {
            ...(speech.languages?.length ? { languageCodes: speech.languages } : {}),
            ...(speech.vocabulary?.length ? { customVocabulary: speech.vocabulary } : {}),
          }
        : {},
      ...(tuned ? { realtimeInputConfig: TURN_TAKING } : {}),
      outputAudioTranscription: {},
    },
  };
}

// What each model was found to accept, so only the first call finds out.
const accepted = new Map();
const REFUSED = 1007;

/** Opens a session, leaving out settings the model refuses rather than losing the call. */
export async function openGeminiLive(options) {
  for (let level = accepted.get(options.model) ?? 0; ; level += 1) {
    try {
      const session = await openSession({ ...options, level });
      if (options.speech?.language) accepted.set(options.model, level);
      return Object.assign(session, { level });
    } catch (error) {
      if (error.code !== REFUSED || level >= 2) throw error;
      console.log(JSON.stringify({ level: "warn", message: "The speech model refused a setting", without: level + 1, error: error.message }));
    }
  }
}

/**
 * @param {object} on onAudio(samples), onTools(calls), onCallerText(text),
 *   onAiText(text), onInterrupted(), onTurnEnd(), onClosed()
 */
async function openSession({ url, apiKey, model, voice, instructions, tools, speech, level, on }) {
  const address = new URL(url);
  address.searchParams.set("key", apiKey);
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";

  const ready = Promise.withResolvers();
  const timer = setTimeout(() => ready.reject(new Error("The speech model did not answer in time")), CONNECT_MS);
  let closing = false;
  let opened = false;

  const send = (message) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  socket.onopen = () => send(setupMessage({ model, voice, instructions, tools, speech, level }));
  // The event can carry the address, which holds the key, so it is never passed on.
  socket.onerror = () => ready.reject(new Error("The speech model connection failed"));
  socket.onclose = ({ code, reason }) => {
    const lost = new Error(`The speech model closed the connection (${code}) ${String(reason).slice(0, 200)}`.trim());
    ready.reject(Object.assign(lost, { code }));
    if (!closing && opened) on.onClosed?.(code);
  };
  socket.onmessage = ({ data }) => {
    let message;
    try {
      message = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    } catch {
      return;
    }
    if (closing) return;
    if (message.setupComplete) {
      opened = true;
      ready.resolve();
    }
    const content = message.serverContent;
    // The caller's words first: they decide whether the rest may be heard.
    if (content?.inputTranscription?.text) on.onCallerText?.(content.inputTranscription.text);
    if (content?.interrupted) on.onInterrupted?.();
    for (const part of content?.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) on.onAudio?.(fromBase64(part.inlineData.data));
    }
    if (content?.outputTranscription?.text) on.onAiText?.(content.outputTranscription.text);
    if (message.toolCall?.functionCalls?.length) on.onTools?.(message.toolCall.functionCalls);
    if (content?.turnComplete) on.onTurnEnd?.();
  };

  const session = {
    sendAudio: (samples) =>
      send({ realtimeInput: { audio: { data: toBase64(samples), mimeType: "audio/pcm;rate=16000" } } }),
    sendText: (text) => send({ realtimeInput: { text } }),
    sendToolResults: (functionResponses) => send({ toolResponse: { functionResponses } }),
    close() {
      closing = true;
      socket.close();
    },
  };

  try {
    await ready.promise;
    return session;
  } catch (error) {
    session.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
