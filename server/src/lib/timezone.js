import { ValidationError } from "./errors.js";

export const DEFAULT_TIMEZONE = "Asia/Kolkata";

/** Accept only time zones this server can actually format dates in. */
export function asTimezone(value) {
  try {
    if (typeof value !== "string" || !value.trim()) throw new RangeError("empty");
    new Intl.DateTimeFormat("en-GB", { timeZone: value.trim() });
    return value.trim();
  } catch {
    throw new ValidationError("timezone must be a time zone such as Asia/Kolkata");
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Today and the week ahead, written out: models are unreliable at working out
 * which weekday a date falls on.
 */
export function describeNow({ timezone, now = new Date() } = {}) {
  let zone = DEFAULT_TIMEZONE;
  try {
    zone = asTimezone(timezone);
  } catch {
    // Nothing saved yet, or no longer valid.
  }
  const part = (options) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options });
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now).split("-").map(Number);
  // Count from noon UTC on the local date, so clock changes cannot skip a day.
  const noon = Date.UTC(year, month - 1, day, 12);
  const label = (offset) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    })
      .format(new Date(noon + offset * DAY_MS))
      .replace(",", "");
  const time = part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);

  return [
    "## Date and time",
    `Now: ${label(0)}, ${time} (${zone}).`,
    `Tomorrow: ${label(1)}.`,
    `After that: ${[2, 3, 4, 5, 6].map(label).join("; ")}.`,
    'Use these to understand "today", "tomorrow" or a weekday. When a customer asks for a day or time, compare it with the opening hours you were given; if you are closed then, say so and suggest a day you are open.',
  ].join("\n");
}
