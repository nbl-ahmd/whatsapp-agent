import { ValidationError } from "../../lib/errors.js";

/**
 * Where a form's answers may go. Answers are whatever a customer typed, so the list is
 * short: nothing here can set a tag, give consent, or touch another customer.
 */

const KEY = /^[a-z][a-z0-9_]{0,39}$/;
// "handoff" is how a chat asks for a person. Our other names start with "_".
const OURS = new Set(["handoff"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateMapping(value = []) {
  if (!Array.isArray(value) || value.length > 30) throw new ValidationError("mapping must be a list of up to 30 answers");
  return value.map((entry) => {
    const field = String(entry?.field ?? "");
    const to = String(entry?.to ?? "");
    if (!field || field.length > 80) throw new ValidationError("Each answer needs a name");
    const [kind, key] = to.split(".");
    const known =
      to === "contact.name" ||
      to === "contact.email" ||
      (["attribute", "variable"].includes(kind) && to === `${kind}.${key}` && KEY.test(key ?? "") && !OURS.has(key));
    if (!known) {
      throw new ValidationError(`"${to}" is not a place to save an answer. Use small letters, numbers and _ in names.`);
    }
    return { field, to };
  });
}

/** One answer as words. Several choices become a list. */
export function asText(value) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(", ");
  return (typeof value === "object" ? JSON.stringify(value) : String(value)).slice(0, 1000);
}

export function readMapping(mapping, answers) {
  const result = { contact: {}, attributes: {}, variables: {} };
  for (const { field, to } of mapping ?? []) {
    const text = Object.hasOwn(answers ?? {}, field) ? asText(answers[field]).trim() : "";
    if (!text) continue;
    const [kind, key] = to.split(".");
    if (to === "contact.email") {
      if (EMAIL.test(text)) result.contact.email = text.slice(0, 254).toLowerCase();
    } else if (to === "contact.name") {
      result.contact.name = text.slice(0, 120);
    } else {
      result[`${kind}s`][key] = text;
    }
  }
  return result;
}
