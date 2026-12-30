import { ExternalServiceError } from "./errors.js";
import { logger } from "./logger.js";

const NEVER_ARRIVED = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"];

/**
 * Another company's service gave no answer at all. People get plain words; the
 * technical reason, such as "The operation was aborted due to timeout", goes to
 * the log. No `details.status`: without an answer nobody knows if it worked.
 *
 * @param {string} [method] Anything but GET may have been carried out, so
 *   "try again" could send a customer the same message twice.
 */
export function unreachable(service, error, method = "GET") {
  const slow = error?.name === "TimeoutError" || error?.name === "AbortError";
  const atStart = service[0].toUpperCase() + service.slice(1);
  const neverArrived = NEVER_ARRIVED.includes(error?.cause?.code);
  logger.warn("No answer from an outside service", { service, error: error?.message, cause: error?.cause?.code });
  return new ExternalServiceError(
    method.toUpperCase() !== "GET" && !neverArrived
      ? `${atStart} did not confirm in time. It may still have worked, so check before you try again.`
      : slow
      ? `${atStart} took too long to answer. Try again in a minute.`
      : `We could not reach ${service}. Try again in a minute.`,
    { reason: slow ? "timeout" : "network" },
  );
}
