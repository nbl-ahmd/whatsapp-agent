export { callsAllowed } from "./media.js";
export { startLocalMedia, stopLocalMedia } from "./local.js";
export { endLiveCalls, handleCallEvent, handleCallWebhook } from "./service.js";

export const descriptor = Object.freeze({
  name: "calls",
  phase: 2,
  description: "Voice calls a customer starts, answered by the AI through the media service.",
});
