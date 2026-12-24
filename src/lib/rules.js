/**
 * The simple view of an automation: "when this happens, send this message".
 * Rules that do more than that stay readable here but are edited on the
 * Automations page.
 */

const WORD_CONDITIONS = ["contains_any", "contains"];

export function isSimpleRule(rule) {
  const conditions = rule.conditions ?? [];
  const actions = rule.actions ?? [];
  return (
    ["MESSAGE_RECEIVED", "CONVERSATION_STARTED", "COMMENT_RECEIVED"].includes(rule.trigger) &&
    conditions.length <= 1 &&
    conditions.every((condition) => WORD_CONDITIONS.includes(condition.type)) &&
    actions.length === 1 &&
    actions[0].type === "send_message"
  );
}

export const wordsOf = (rule) => String(rule.conditions?.[0]?.value ?? "");

export function describeRule(rule) {
  if (!isSimpleRule(rule)) return "Several steps, set up in Advanced rules";
  const words = wordsOf(rule);
  if (rule.trigger === "CONVERSATION_STARTED") return "First message from someone new";
  const what = rule.trigger === "COMMENT_RECEIVED" ? "comment" : "message";
  return words ? `A ${what} has: ${words}` : `Every ${what}`;
}

/** Rules a channel's page should list. */
export function rulesFor(rules, channel, comments) {
  return (rules ?? []).filter((rule) =>
    comments
      ? rule.trigger === "COMMENT_RECEIVED"
      : rule.trigger !== "COMMENT_RECEIVED" && (!rule.channel || rule.channel === channel),
  );
}
