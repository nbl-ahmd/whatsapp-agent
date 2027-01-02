import { ExternalServiceError, ValidationError } from "../../../lib/errors.js";
import { assertPublicUrl } from "../../../lib/publicUrl.js";
import { unreachable } from "../../../lib/unreachable.js";

/**
 * A client for outside tool servers (Model Context Protocol, over HTTP only: we never
 * start a program for a business). The server is not ours, so its address is checked on
 * every call, redirects are refused, and time and size are limited.
 */

const VERSION = "2025-06-18";
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 32 * 1024;
// A list of tools with their schemas is longer than an answer.
const MAX_LIST_BYTES = 512 * 1024;
const MAX_PAGES = 5;

const tooLong = () => new ExternalServiceError("The tool server sent too much");

/** The answer to request `id`, from plain JSON or an event stream that may stay open. */
async function readAnswer(response, id, maxBytes) {
  const stream = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  const find = (json) => {
    try {
      const message = JSON.parse(json);
      return [message].flat().find((entry) => entry?.id === id && ("result" in entry || "error" in entry));
    } catch {
      return undefined;
    }
  };
  const takeEvents = (rest) => {
    const events = rest.replaceAll("\r\n", "\n").split("\n\n");
    text = events.pop();
    for (const event of events) {
      const data = event.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart());
      const found = find(data.join("\n"));
      if (found) return found;
    }
    return undefined;
  };
  // Leaving the loop closes the connection.
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw tooLong();
    text += decoder.decode(chunk, { stream: true });
    const found = stream ? takeEvents(text) : undefined;
    if (found) return found;
  }
  return stream ? takeEvents(`${text}\n\n`) : find(text);
}

export function createMcpAdapter({ credentials = {}, config = {} }) {
  /** One visit: say hello, then ask. */
  async function visit(ask) {
    const url = await assertPublicUrl(config.url, "Server address");
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    let session = null;
    let version = null;
    let lastId = 0;

    async function post(message) {
      try {
        const response = await fetch(url, {
          method: "POST",
          redirect: "manual",
          signal,
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            ...(credentials.token ? { authorization: `Bearer ${credentials.token}` } : {}),
            ...(session ? { "mcp-session-id": session } : {}),
            ...(version ? { "mcp-protocol-version": version } : {}),
          },
          body: JSON.stringify({ jsonrpc: "2.0", ...message }),
        });
        if (response.ok) return response;
        await response.body?.cancel();
        throw new ExternalServiceError(
          [401, 403].includes(response.status) ? "The tool server refused the key" : `The tool server answered ${response.status}`,
        );
      } catch (error) {
        throw error instanceof ExternalServiceError ? error : unreachable("the tool server", error, "POST");
      }
    }

    async function request(method, params, maxBytes = MAX_BYTES) {
      const id = (lastId += 1);
      const response = await post({ id, method, params });
      session = response.headers.get("mcp-session-id") ?? session;
      let answer;
      try {
        answer = await readAnswer(response, id, maxBytes);
      } catch (error) {
        throw error instanceof ExternalServiceError ? error : unreachable("the tool server", error, "POST");
      }
      if (!answer) throw new ExternalServiceError("The tool server sent an answer we cannot read");
      if (answer.error) throw new ExternalServiceError(`The tool server said: ${String(answer.error.message).slice(0, 200)}`);
      return answer.result ?? {};
    }

    const hello = await request("initialize", {
      protocolVersion: VERSION,
      capabilities: {},
      clientInfo: { name: "messaging-assistant", version: "1.0.0" },
    });
    version = String(hello.protocolVersion ?? VERSION).slice(0, 20);
    const ready = await post({ method: "notifications/initialized" });
    await ready.body?.cancel();
    return ask(request);
  }

  async function listTools() {
    return visit(async (request) => {
      const tools = [];
      let cursor;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const result = await request("tools/list", cursor ? { cursor } : {}, MAX_LIST_BYTES);
        if (Array.isArray(result.tools)) tools.push(...result.tools);
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return tools;
    });
  }

  return {
    listTools,
    async callTool({ name, args = {} }) {
      const result = await visit((request) => request("tools/call", { name, arguments: args }));
      const words = (Array.isArray(result.content) ? result.content : [])
        .filter((part) => part?.type === "text")
        .map(({ text }) => String(text))
        .join("\n");
      const text = words || (result.structuredContent ? JSON.stringify(result.structuredContent) : "");
      if (result.isError) throw new ValidationError(`The tool could not do it: ${text.slice(0, 300) || "no reason given"}`);
      return text;
    },
    async ping() {
      return { tools: (await listTools()).length };
    },
  };
}
