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

export function setupMessage({ model, voice, instructions, tools = [] }) {
  return {
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        ...(voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } : {}),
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
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}

/**
 * @param {object} on onAudio(samples), onTools(calls), onCallerText(text),
 *   onAiText(text), onInterrupted(), onTurnEnd(), onClosed()
 */
export async function openGeminiLive({ url, apiKey, model, voice, instructions, tools, on }) {
  const address = new URL(url);
  address.searchParams.set("key", apiKey);
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";

  const ready = Promise.withResolvers();
  const timer = setTimeout(() => ready.reject(new Error("The speech model did not answer in time")), CONNECT_MS);
  let closing = false;

  const send = (message) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  socket.onopen = () => send(setupMessage({ model, voice, instructions, tools }));
  // The event can carry the address, which holds the key, so it is never passed on.
  socket.onerror = () => ready.reject(new Error("The speech model connection failed"));
  socket.onclose = ({ code, reason }) => {
    ready.reject(new Error(`The speech model closed the connection (${code}) ${String(reason).slice(0, 200)}`.trim()));
    if (!closing) on.onClosed?.(code);
  };
  socket.onmessage = ({ data }) => {
    let message;
    try {
      message = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    } catch {
      return;
    }
    if (closing) return;
    if (message.setupComplete) ready.resolve();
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
