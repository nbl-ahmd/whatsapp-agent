import { ValidationError } from "./errors.js";

const MAX_AHEAD_MS = 366 * 24 * 60 * 60_000;

/** A future instant within a year, from an ISO string. */
export function futureDate(value, field = "sendAt") {
  const date = new Date(typeof value === "string" ? value : Number.NaN);
  const ahead = date.getTime() - Date.now();
  if (!(ahead > 0 && ahead <= MAX_AHEAD_MS)) {
    throw new ValidationError(`${field} must be a time in the next year`);
  }
  return date;
}
