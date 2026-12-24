import { AUTOMATION_ACTION, AUTOMATION_CONDITION, CHANNEL, EVENT_TYPE } from "../../lib/constants.js";
import { ValidationError } from "../../lib/errors.js";

/**
 * JSON workflow validation. Workflows are stored as JSON, so this is the only
 * thing standing between a hand-edited definition and the engine. It validates
 * and normalizes rather than trusting the shape.
 */

const TRIGGERS = Object.values(EVENT_TYPE);
const CONDITION_TYPES = Object.values(AUTOMATION_CONDITION);
const ACTION_TYPES = Object.values(AUTOMATION_ACTION);

// Longer waits would be skipped by the engine, so refuse them up front.
const MAX_DELAY_SECONDS = 5;

const ACTION_REQUIREMENTS = {
  [AUTOMATION_ACTION.SEND_MESSAGE]: ["text"],
  [AUTOMATION_ACTION.SEND_TEMPLATE]: ["name"],
  [AUTOMATION_ACTION.SEND_FLOW]: ["flowToken"],
  [AUTOMATION_ACTION.ADD_TAG]: ["tag"],
  [AUTOMATION_ACTION.REMOVE_TAG]: ["tag"],
  [AUTOMATION_ACTION.SET_VARIABLE]: ["key", "value"],
  [AUTOMATION_ACTION.WEBHOOK]: ["url"],
  [AUTOMATION_ACTION.DELAY]: ["seconds"],
  [AUTOMATION_ACTION.ASSIGN_AGENT]: [],
  [AUTOMATION_ACTION.AI_AGENT]: [],
  [AUTOMATION_ACTION.HANDOFF_HUMAN]: [],
};

const CONDITION_REQUIREMENTS = {
  [AUTOMATION_CONDITION.CONTAINS]: ["value"],
  [AUTOMATION_CONDITION.CONTAINS_ANY]: ["value"],
  [AUTOMATION_CONDITION.EQUALS]: ["value"],
  [AUTOMATION_CONDITION.STARTS_WITH]: ["value"],
  [AUTOMATION_CONDITION.VARIABLE_EQUALS]: ["key", "value"],
  [AUTOMATION_CONDITION.CONTACT_TAG]: ["value"],
  [AUTOMATION_CONDITION.AI_INTENT]: ["value"],
};

const DEFAULT_LABEL = {
  [AUTOMATION_CONDITION.CONTAINS]: "message contains",
  [AUTOMATION_CONDITION.CONTAINS_ANY]: "message has one of",
  [AUTOMATION_CONDITION.EQUALS]: "message equals",
  [AUTOMATION_CONDITION.STARTS_WITH]: "message starts with",
  [AUTOMATION_CONDITION.VARIABLE_EQUALS]: "variable equals",
  [AUTOMATION_CONDITION.CONTACT_TAG]: "contact has tag",
  [AUTOMATION_CONDITION.AI_INTENT]: "AI intent is",
};

export function validateTrigger(trigger) {
  if (!TRIGGERS.includes(trigger)) {
    throw new ValidationError(`trigger must be one of: ${TRIGGERS.join(", ")}`);
  }
  return trigger;
}

export function validateConditions(conditions) {
  if (conditions === undefined || conditions === null) return [];
  if (!Array.isArray(conditions)) throw new ValidationError("conditions must be an array");

  return conditions.map((condition, index) => {
    if (!condition || typeof condition !== "object") {
      throw new ValidationError(`conditions[${index}] must be an object`);
    }
    if (!CONDITION_TYPES.includes(condition.type)) {
      throw new ValidationError(
        `conditions[${index}].type must be one of: ${CONDITION_TYPES.join(", ")}`,
      );
    }

    for (const field of CONDITION_REQUIREMENTS[condition.type]) {
      if (condition[field] === undefined || condition[field] === "") {
        throw new ValidationError(`conditions[${index}].${field} is required for ${condition.type}`);
      }
    }

    return {
      type: condition.type,
      ...(condition.key !== undefined ? { key: String(condition.key) } : {}),
      value: condition.value === undefined ? undefined : String(condition.value),
      ...(condition.operator !== undefined ? { operator: String(condition.operator) } : {}),
      ...(condition.label !== undefined
        ? { label: String(condition.label) }
        : { label: `${DEFAULT_LABEL[condition.type]} "${condition.value}"` }),
    };
  });
}

export function validateActions(actions) {
  if (!actions || !Array.isArray(actions) || actions.length === 0) {
    throw new ValidationError("actions must be a non-empty array");
  }
  if (actions.length > 20) throw new ValidationError("actions must have at most 20 entries");

  return actions.map((action, index) => {
    if (!action || typeof action !== "object") {
      throw new ValidationError(`actions[${index}] must be an object`);
    }
    if (!ACTION_TYPES.includes(action.type)) {
      throw new ValidationError(`actions[${index}].type must be one of: ${ACTION_TYPES.join(", ")}`);
    }

    for (const field of ACTION_REQUIREMENTS[action.type]) {
      if (action[field] === undefined || action[field] === "") {
        throw new ValidationError(`actions[${index}].${field} is required for ${action.type}`);
      }
    }

    if (action.type === AUTOMATION_ACTION.WEBHOOK) {
      let url;
      try {
        url = new URL(String(action.url));
      } catch {
        throw new ValidationError(`actions[${index}].url must be a valid absolute URL`);
      }
      if (!["http:", "https:"].includes(url.protocol)) {
        throw new ValidationError(`actions[${index}].url must use http or https`);
      }
    }

    if (action.type === AUTOMATION_ACTION.DELAY) {
      const seconds = Number(action.seconds);
      if (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_DELAY_SECONDS) {
        throw new ValidationError(`actions[${index}].seconds must be between 1 and ${MAX_DELAY_SECONDS}`);
      }
    }

    if (action.type === AUTOMATION_ACTION.SEND_FLOW) {
      const hasInteractiveFlow = Boolean(action.flowId || action.flowName);
      const templateName = action.templateName ?? action.template_name;
      if (!hasInteractiveFlow && !templateName) {
        throw new ValidationError(
          `actions[${index}] needs flowId/flowName, or templateName for a test number`,
        );
      }
      if (templateName && !String(templateName).trim()) {
        throw new ValidationError(`actions[${index}].templateName cannot be empty`);
      }
    }

    return action;
  });
}

// A comment has no contact or conversation yet, so only its text can be tested.
const TEXT_CONDITIONS = [
  AUTOMATION_CONDITION.CONTAINS,
  AUTOMATION_CONDITION.CONTAINS_ANY,
  AUTOMATION_CONDITION.EQUALS,
  AUTOMATION_CONDITION.STARTS_WITH,
];

function validateCommentWorkflow({ conditions, actions }) {
  if (actions.length !== 1 || actions[0].type !== AUTOMATION_ACTION.SEND_MESSAGE) {
    throw new ValidationError("A comment rule sends exactly one message");
  }
  if (Buffer.byteLength(String(actions[0].text)) > 1000) {
    throw new ValidationError("An Instagram message must be at most 1000 characters");
  }
  if (conditions.some((condition) => !TEXT_CONDITIONS.includes(condition.type))) {
    throw new ValidationError("A comment rule can only check the comment's text");
  }
}

/** Null means every channel. Comments exist only on Instagram, forms only on WhatsApp. */
export function validateRuleChannel(channel, trigger) {
  if (trigger === EVENT_TYPE.COMMENT_RECEIVED) return CHANNEL.INSTAGRAM;
  if (channel === undefined || channel === null || channel === "") return null;
  if (!Object.values(CHANNEL).includes(channel)) {
    throw new ValidationError(`channel must be one of: ${Object.values(CHANNEL).join(", ")}`);
  }
  return channel;
}

/** Validate and normalize a whole workflow definition. */
export function validateWorkflow({ trigger, conditions, actions }) {
  const workflow = {
    trigger: validateTrigger(trigger),
    conditions: validateConditions(conditions),
    actions: validateActions(actions),
  };
  if (trigger === EVENT_TYPE.COMMENT_RECEIVED) validateCommentWorkflow(workflow);
  return workflow;
}
