import { ExternalServiceError } from "./errors.js";
import { logger } from "./logger.js";

/**
 * Another company's service gave no answer at all. People get plain words; the
 * technical reason, such as "The operation was aborted due to timeout", goes to
 * the log. No `details.status`: without an answer nobody knows if it worked.
 */
export function unreachable(service, error) {
  const slow = error?.name === "TimeoutError" || error?.name === "AbortError";
  logger.warn("No answer from an outside service", { service, error: error?.message, cause: error?.cause?.code });
  return new ExternalServiceError(
    slow
      ? `${service} took too long to answer. Try again in a minute.`
      : `We could not reach ${service}. Try again in a minute.`,
    { reason: slow ? "timeout" : "network" },
  );
}
