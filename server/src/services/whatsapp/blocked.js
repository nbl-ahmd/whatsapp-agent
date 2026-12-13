import { env } from "../../config/env.js";

/**
 * Numbers this deployment must never message or process, whatever the database
 * says. Set WHATSAPP_BLOCKED_NUMBERS to a comma separated list of display
 * numbers; spaces and "+" are ignored.
 */
const digits = (value) => String(value ?? "").replace(/\D/g, "");

export function isBlockedNumber(record) {
  const number = digits(record?.displayPhoneNumber);
  return Boolean(number) && env.meta.blockedNumbers.split(",").map(digits).includes(number);
}
