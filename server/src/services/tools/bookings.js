import { createHash } from "node:crypto";
import { prisma } from "../../db/prisma.js";
import { CONVERSATION_MODE } from "../../lib/constants.js";
import { NotFoundError, ValidationError } from "../../lib/errors.js";
import { organizationTimezone } from "../../lib/timezone.js";
import {
  cancelBooking,
  changeBooking,
  checkAvailability,
  createBooking,
  describeBooking,
  listContactBookings,
  quoteBooking,
  quoteChange,
} from "../bookings/service.js";
import { bookingSettings, findService, priceText } from "../bookings/settings.js";
import { getConversation, setConversationVariables } from "../conversations/service.js";
import { sendFlowMessage, sendToConversation } from "../messages/outbound.js";

/** Tools for booking, and for showing a customer the place itself. */

const WHEN = {
  date: { type: "string", description: "First day, YYYY-MM-DD" },
  nights: { type: "integer", description: "Number of nights, for stays only" },
  guests: { type: "integer", description: "Total number of guests" },
  units: { type: "integer", description: "How many rooms or tables; leave out to let the system work it out" },
};

const loadOrganization = ({ organizationId }) => prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });

/** The chat to send into, refused once a person has taken over. */
async function openChat({ organizationId, conversationId }) {
  const conversation = await getConversation({ organizationId, conversationId });
  if (!conversation) throw new NotFoundError("Conversation not found");
  if (conversation.mode !== CONVERSATION_MODE.AI) {
    throw new ValidationError("Conversation is not in AI mode; a human owns the reply");
  }
  const contact = await prisma.contact.findFirst({ where: { id: conversation.contactId, organizationId } });
  return { organizationId, conversation, contact };
}

const keyFor = (context, name) => (context.replyKey ? `${context.replyKey}:${name}` : null);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

const QUOTE = "_booking_quote";
const ZEROS = ["\u0660", "\u06F0", "\u0966", "\u0BE6", "\u0D66"].map((zero) => zero.charCodeAt(0));

/** Digits as 0-9 without separators, so a price is found in any script. */
const plainDigits = (text) =>
  String(text ?? "")
    .replace(/\p{Nd}/gu, (digit) => {
      const zero = ZEROS.find((start) => digit.charCodeAt(0) >= start && digit.charCodeAt(0) <= start + 9);
      return zero ? String(digit.charCodeAt(0) - zero) : digit;
    })
    .replace(/(?<=\d),(?=\d)/g, "");

/** The number on its own, so 9 is not found in 19 or 2,900. */
const shows = (text, number) => new RegExp(`(?<![\\d.])0?${String(number).replace(".", "\\.")}(?!\\d)`).test(text);

/**
 * A "yes" counts only once the customer has seen the exact total and the day.
 * If no recent message of ours shows both, the first try is refused with the words to say, and
 * the same booking goes through on the customer's next message.
 */
async function requireQuoted({ quote: { total, date, summary }, context }) {
  const { organizationId, conversationId, replyKey } = context;
  const said = await prisma.message.findMany({
    where: { organizationId, conversationId, direction: "outbound", text: { not: null } },
    orderBy: { createdAt: "desc" },
    take: 6,
    select: { text: true },
  });
  const dayOfMonth = Number(date.slice(-2));
  const told = said.map(({ text }) => plainDigits(text));
  if (told.some((text) => shows(text, dayOfMonth) && (!total || shows(text, total)))) return;

  const conversation = await getConversation({ organizationId, conversationId });
  const earlier = conversation?.variables?.[QUOTE];
  if (earlier?.summary === summary && earlier.replyKey !== replyKey) return;
  await setConversationVariables({
    organizationId,
    conversationId,
    variables: { [QUOTE]: { summary, replyKey: replyKey ?? null } },
  });
  throw new ValidationError(
    `Nothing is booked or changed yet: the customer has not been told the day and total. Tell them this and ask for a yes: ${summary}`,
  );
}

export const bookingTools = [
  {
    name: "check_availability",
    description:
      "See what is free on a date and the exact total price. Name a service, or leave it out to compare everything. Always call this before quoting availability or a total.",
    permission: "read",
    inputSchema: {
      type: "object",
      properties: { service: { type: "string", description: "Exact name of what to book" }, ...WHEN },
      required: ["date"],
      additionalProperties: false,
    },
    execute: ({ args, context }) => checkAvailability({ organizationId: context.organizationId, args }),
  },
  {
    name: "create_booking",
    description:
      "Book for this customer. Call it only after check_availability, and only after the customer clearly said yes to the service, dates, guests and total. Returns the booking reference.",
    permission: "write",
    inputSchema: {
      type: "object",
      properties: {
        service: { type: "string", description: "Exact name of what to book" },
        ...WHEN,
        time: { type: "string", description: "Start time HH:MM, for services with set times" },
        name: { type: "string", description: "Name for the booking" },
        notes: { type: "string", description: "Special requests, in the customer's words" },
      },
      required: ["service", "date", "guests"],
      additionalProperties: false,
    },
    async execute({ args, context }) {
      const { organizationId } = context;
      await requireQuoted({ quote: await quoteBooking({ organizationId, args }), context });
      const { booking, existing } = await createBooking({
        organizationId: context.organizationId,
        contactId: context.contactId,
        conversationId: context.conversationId,
        args,
        idempotencyKey: keyFor(context, `booking:${digest(args)}`),
      });
      const organization = await loadOrganization(context);
      return {
        ...describeBooking(booking, organizationTimezone(organization)),
        ...(existing ? { note: "This is the booking made a moment ago; nothing was booked twice. If they want another one as well, tell them the team will add it and call handoff_to_human." } : {}),
      };
    },
  },
  {
    name: "list_my_bookings",
    description: "List this customer's own upcoming bookings with their references.",
    permission: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute({ context }) {
      const [bookings, organization] = await Promise.all([listContactBookings(context), loadOrganization(context)]);
      return { bookings: bookings.map((booking) => describeBooking(booking, organizationTimezone(organization))) };
    },
  },
  {
    name: "change_booking",
    description:
      "Move one of this customer's own bookings to another date, time or number of guests. It keeps its reference. Give only what changes. Check the new date with check_availability first, and call it only after the customer clearly said yes to the change.",
    permission: "write",
    inputSchema: {
      type: "object",
      properties: {
        reference: { type: "string" },
        date: { type: "string", description: "New first day, YYYY-MM-DD" },
        nights: { type: "integer", description: "New number of nights, for stays only" },
        time: { type: "string", description: "New start time HH:MM, for services with set times" },
        guests: { type: "integer", description: "New total number of guests" },
      },
      required: ["reference"],
      additionalProperties: false,
    },
    async execute({ args, context }) {
      const { organizationId, contactId } = context;
      await requireQuoted({ quote: await quoteChange({ organizationId, contactId, args }), context });
      const { booking, changed } = await changeBooking({ organizationId, contactId, args });
      const organization = await loadOrganization(context);
      return {
        ...describeBooking(booking, organizationTimezone(organization)),
        note: changed ? "Moved. The reference is the same." : "It was already like this; nothing changed.",
      };
    },
  },
  {
    name: "cancel_booking",
    description:
      "Cancel one of this customer's own bookings by its reference. Explain the cancellation rules first, and call it only after the customer clearly said yes to cancelling.",
    permission: "write",
    inputSchema: {
      type: "object",
      properties: { reference: { type: "string" } },
      required: ["reference"],
      additionalProperties: false,
    },
    async execute({ args, context }) {
      const booking = await cancelBooking({
        organizationId: context.organizationId,
        contactId: context.contactId,
        reference: args.reference,
        actor: "ai",
      });
      return { reference: booking.reference, status: booking.status, service: booking.serviceName };
    },
  },
  {
    name: "send_location",
    description:
      "Send the business's location as a map pin. Use when the customer asks where you are or how to get there. Then reply with directions.",
    permission: "write",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute({ context }) {
      const { location } = bookingSettings(await loadOrganization(context));
      if (!location) throw new ValidationError("No location is saved");
      const chat = await openChat(context);
      await sendToConversation({ ...chat, type: "location", location, idempotencyKey: keyFor(context, "location") });
      return { sent: true, note: "The map pin was sent. Do not paste the address or a link again." };
    },
  },
  {
    name: "send_photo",
    description:
      "Send the photo of one thing that can be booked. Use when the customer asks to see it or is choosing between options. At most two per reply.",
    permission: "write",
    inputSchema: {
      type: "object",
      properties: { service: { type: "string", description: "Exact name of what to show" } },
      required: ["service"],
      additionalProperties: false,
    },
    async execute({ args, context }) {
      const settings = bookingSettings(await loadOrganization(context));
      const service = findService(settings, args.service);
      if (!service?.photo) {
        const shown = settings.services.filter(({ photo }) => photo).map(({ name }) => name);
        throw new ValidationError(`There are photos of: ${shown.join(", ")}`);
      }
      const chat = await openChat(context);
      await sendToConversation({
        ...chat,
        type: "image",
        media: { link: service.photo, caption: `${service.name}, ${priceText(service, settings.currency)}` },
        idempotencyKey: keyFor(context, `photo:${service.key}`),
      });
      return { sent: true, note: "The photo was sent with its name and price." };
    },
  },
  {
    name: "send_booking_form",
    description:
      "Send a form the customer can fill in to give dates and guests in one go. Offer it when they want to book and have not given details. If it fails, ask for the details in the chat instead.",
    permission: "write",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute({ context }) {
      const { formId } = bookingSettings(await loadOrganization(context));
      if (!formId) throw new ValidationError("No booking form is set up; ask in the chat");
      const { conversation, contact } = await openChat(context);
      await sendFlowMessage({
        organizationId: context.organizationId,
        phoneNumberId: conversation.phoneNumberId,
        to: contact.waId,
        flowId: formId,
        flowCta: "Fill in details",
        bodyText: "Tell us your dates and we will check what is free.",
        idempotencyKey: keyFor(context, "form"),
      });
      return { sent: true, note: "The form was sent. Its answers arrive as the customer's next message." };
    },
  },
];
