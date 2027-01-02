import { ConflictError, ForbiddenError, ValidationError } from "../../lib/errors.js";
import { asString } from "../../lib/validate.js";
import { createAutomation } from "../automation/index.js";
import { createFlow } from "../whatsapp/flows.js";
import { ensureFlowKeys } from "../whatsapp/flow-keys.js";
import { saveForm } from "./index.js";
import { LIVE_BOOKING } from "./live.js";
import { assertBookable, LIVE_BOOKING_JSON } from "./live-booking.js";

/**
 * Ready-made forms. Each comes with places for its answers and a rule that sends it,
 * switched off. The form stays a draft at Meta until someone has looked at it.
 */

const input = (name, label, extra = {}) => ({ type: "TextInput", name, label, required: true, ...extra });
const choices = (name, label, titles) => ({
  type: "RadioButtonsGroup",
  name,
  label,
  required: true,
  "data-source": titles.map((title) => ({ id: title.toLowerCase().replaceAll(" ", "_"), title })),
});

function oneScreen({ id, title, heading, button, fields }) {
  return {
    version: "6.0",
    screens: [
      {
        id,
        title,
        terminal: true,
        success: true,
        data: {},
        layout: {
          type: "SingleColumnLayout",
          children: [
            { type: "TextHeading", text: heading },
            ...fields,
            {
              type: "Footer",
              label: button,
              "on-click-action": {
                name: "complete",
                payload: Object.fromEntries(fields.map(({ name }) => [name, `\${form.${name}}`])),
              },
            },
          ],
        },
      },
    ],
  };
}

export const FORM_PRESETS = {
  lead: {
    name: "Ask for a call",
    category: "LEAD_GENERATION",
    json: oneScreen({
      id: "LEAD",
      title: "Ask for a call",
      heading: "How can we reach you?",
      button: "Send",
      fields: [
        input("name", "Your name"),
        input("email", "Email", { "input-type": "email", required: false }),
        input("interest", "What do you need?"),
        choices("time", "Best time to call", ["Morning", "Afternoon", "Evening"]),
      ],
    }),
    mapping: [
      { field: "name", to: "contact.name" },
      { field: "email", to: "contact.email" },
      { field: "interest", to: "attribute.interest" },
      { field: "time", to: "variable.call_time" },
    ],
    rule: { words: "call me, callback, call back, quote", text: "Leave your details and we will call you.", button: "Leave details" },
  },
  appointment: {
    name: "Ask for an appointment",
    category: "APPOINTMENT_BOOKING",
    json: oneScreen({
      id: "APPOINTMENT",
      title: "Appointment",
      heading: "When would you like to come?",
      button: "Send request",
      fields: [
        input("name", "Your name"),
        { type: "DatePicker", name: "date", label: "Day", required: true },
        choices("time", "Time of day", ["Morning", "Afternoon", "Evening"]),
        input("service", "What is it for?", { required: false }),
      ],
    }),
    mapping: [
      { field: "name", to: "contact.name" },
      { field: "date", to: "variable.appointment_date" },
      { field: "time", to: "variable.appointment_time" },
    ],
    rule: { words: "appointment, book, booking", text: "Tell us when suits you and we will confirm.", button: "Choose a time" },
  },
  order: {
    name: "Order request",
    category: "OTHER",
    json: oneScreen({
      id: "ORDER",
      title: "Order request",
      heading: "What would you like to order?",
      button: "Send order",
      fields: [
        input("name", "Your name"),
        { type: "TextArea", name: "items", label: "Items and how many", required: true },
        { type: "TextArea", name: "address", label: "Delivery address", required: true },
        choices("payment", "How will you pay?", ["Cash on delivery", "Pay online"]),
      ],
    }),
    mapping: [
      { field: "name", to: "contact.name" },
      { field: "address", to: "attribute.address" },
      { field: "payment", to: "variable.payment" },
    ],
    rule: { words: "order, buy", text: "Tell us what you would like and where to bring it.", button: "Order" },
  },
};

// Shows what is free and books it, so it needs our endpoint.
FORM_PRESETS[LIVE_BOOKING] = {
  name: "Book a time",
  category: "APPOINTMENT_BOOKING",
  json: LIVE_BOOKING_JSON,
  mapping: [{ field: "name", to: "contact.name" }],
  rule: { words: "appointment, book, booking", text: "See what is free and book in a minute.", button: "See free times" },
  live: true,
};

/** The rule that sends a form, switched off. Null when the plan has no room for one. */
export async function addFormRule({ organizationId, flowId, name, rule, req }) {
  const create = (title) =>
    createAutomation({
      organizationId,
      name: title,
      description: "Sends a form when a customer writes one of these words.",
      channel: "whatsapp",
      trigger: "MESSAGE_RECEIVED",
      conditions: [{ type: "contains_any", value: rule.words }],
      actions: [{ type: "send_flow", flowId, flowToken: "unused", flowCta: rule.button, bodyText: rule.text }],
      isActive: false,
      req,
    });
  try {
    return await create(`Form: ${name}`).catch((error) => {
      if (!(error instanceof ConflictError)) throw error;
      return create(`Form: ${name} ${flowId.slice(-6)}`);
    });
  } catch (error) {
    if (error instanceof ForbiddenError) return null;
    throw error;
  }
}

export async function createPresetForm({ organizationId, preset, phoneNumberId, baseUrl = null, userId = null, req = null }) {
  const chosen = Object.hasOwn(FORM_PRESETS, preset ?? "") ? FORM_PRESETS[preset] : null;
  if (!chosen) throw new ValidationError(`preset must be one of: ${Object.keys(FORM_PRESETS).join(", ")}`);
  const number = asString(phoneNumberId, "phoneNumberId", { required: true, max: 64 });
  let endpointUri = null;
  if (chosen.live) {
    await assertBookable({ organizationId });
    const accountId = await ensureFlowKeys({ organizationId, phoneNumberId: number });
    endpointUri = `${baseUrl}/api/webhooks/whatsapp/forms/${accountId}`;
  }
  const { flow } = await createFlow({
    organizationId,
    phoneNumberId: number,
    endpointUri,
    name: chosen.name,
    categories: [chosen.category],
    flowJson: chosen.json,
    req,
  });
  await saveForm({ organizationId, metaFlowId: flow.id, name: chosen.name, kind: preset, mapping: chosen.mapping, userId, req });
  const rule = await addFormRule({ organizationId, flowId: flow.id, name: chosen.name, rule: chosen.rule, req });
  return { flow, rule: rule && { id: rule.id, name: rule.name } };
}
