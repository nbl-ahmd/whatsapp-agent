import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { encryptSecret } from "../src/lib/crypto.js";
import { zonedInstant } from "../src/lib/timezone.js";
import { contentOf, handleInboundWithAgent, plainBold, runAgentForConversation } from "../src/services/ai/agent.js";
import {
  cancelBooking,
  changeBooking,
  checkAvailability,
  confirmBooking,
  createBooking,
  listBookings,
  listContactBookings,
} from "../src/services/bookings/service.js";
import {
  bookingSettings,
  describeBookings,
  unavailableBookingTools,
  updateBookingSettings,
  validateBookingSettings,
} from "../src/services/bookings/settings.js";
import { listWaiting } from "../src/services/conversations/service.js";
import { tokenize, scoreDoc } from "../src/services/knowledge/index.js";
import { normalizeChoices, sendToConversation } from "../src/services/messages/outbound.js";
import { executeTool } from "../src/services/tools/index.js";
import { processInboundEvent } from "../src/services/workers/index.js";

after(async () => {
  await prisma.$disconnect();
});

const DAY = 24 * 60 * 60_000;
const day = (ahead) => new Date(Date.now() + ahead * DAY).toISOString().slice(0, 10);
const rand = () => Math.random().toString(36).slice(2, 8);

const SETTINGS = {
  enabled: true,
  location: { name: "Heron Bay", address: "Lake Road", latitude: 9.6, longitude: 76.4 },
  services: [
    { name: "Garden Cottage", kind: "stay", price: 5000, capacity: 2, maxGuests: 2, photo: "https://x.test/a.png" },
    { name: "Sunset Cruise", kind: "slot", price: 800, perPerson: true, capacity: 6, times: ["17:00", "07:00"] },
  ],
};

async function setUp(t, settings = SETTINGS) {
  const organization = await prisma.organization.create({
    data: { name: "Bookings Org", slug: `book-${rand()}`, plan: "unlimited", settings: { timezone: "Asia/Kolkata" } },
  });
  const organizationId = organization.id;
  t.after(() => prisma.organization.delete({ where: { id: organizationId } }));
  if (settings) await updateBookingSettings({ organizationId, data: settings });
  const account = await prisma.whatsAppAccount.create({ data: { organizationId, name: "sim", status: "ACTIVE" } });
  const number = await prisma.whatsAppPhoneNumber.create({
    data: {
      organizationId,
      whatsappAccountId: account.id,
      phoneNumberId: `bk-${rand()}`,
      displayPhoneNumber: "+15550188",
      status: "CONNECTED",
      providerMode: "simulator",
    },
  });
  const contact = await prisma.contact.create({ data: { organizationId, waId: "15550018" } });
  const conversation = await prisma.conversation.create({
    data: { organizationId, contactId: contact.id, phoneNumberId: number.id },
  });
  const say = (data) =>
    prisma.message.create({
      data: {
        organizationId,
        contactId: contact.id,
        conversationId: conversation.id,
        phoneNumberId: number.id,
        direction: "inbound",
        type: "text",
        ...data,
      },
    });
  return { organizationId, contact, conversation, number, say };
}

async function addAgent(organizationId, names) {
  await prisma.organizationSettings.create({
    data: { organizationId, aiProvider: "openai", aiApiKey: encryptSecret("test-key"), aiModel: "m" },
  });
  const tools = [];
  for (const name of names) {
    tools.push(
      await prisma.tool.create({
        data: { organizationId, name, description: "old", permission: "write", inputSchema: {}, isActive: true },
      }),
    );
  }
  return prisma.aIAgent.create({
    data: { organizationId, name: "Front", isActive: true, tools: { connect: tools.map(({ id }) => ({ id })) } },
  });
}

const words = (content) => Response.json({ choices: [{ message: { content } }] });
const call = (name, args = {}) =>
  Response.json({
    choices: [{ message: { tool_calls: [{ id: `c${rand()}`, function: { name, arguments: JSON.stringify(args) } }] } }],
  });

test("a time in the business's zone becomes the right instant, across clock changes too", () => {
  assert.equal(zonedInstant("2027-01-05", "14:00", "Asia/Kolkata").toISOString(), "2027-01-05T08:30:00.000Z");
  assert.equal(zonedInstant("2027-07-05", "14:00", "Europe/London").toISOString(), "2027-07-05T13:00:00.000Z");
  assert.equal(zonedInstant("2027-03-28", "03:00", "Europe/London").toISOString(), "2027-03-28T02:00:00.000Z");
});

test("the server works out rooms, nights and price", async (t) => {
  const { organizationId } = await setUp(t);
  const { results } = await checkAvailability({
    organizationId,
    args: { service: "garden", date: day(5), nights: 2, guests: 3 },
  });
  assert.equal(results[0].units, 2);
  assert.equal(results[0].available, true);
  assert.match(results[0].total, /20,000/);
  const weekday = new Date(`${day(5)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  assert.ok(results[0].day.startsWith(weekday));
});

test("a stay is refused only when one of its own nights is full", async (t) => {
  const { organizationId, contact } = await setUp(t);
  const book = (from, nights, units) =>
    createBooking({
      organizationId,
      contactId: contact.id,
      args: { service: "Garden Cottage", date: day(from), nights, guests: 1, units },
    });
  // Two back-to-back stays use one cottage between them, not two.
  await book(5, 1, 1);
  await book(6, 1, 1);
  await book(5, 2, 1);
  await assert.rejects(book(6, 2, 1), /Fully booked/);
  // Someone leaves that morning, so the night itself is free.
  await book(7, 1, 2);
});

test("two people asking at once cannot both take the last place", async (t) => {
  const { organizationId, contact } = await setUp(t);
  const other = await prisma.contact.create({ data: { organizationId, waId: "15550019" } });
  const args = { service: "Garden Cottage", date: day(9), nights: 1, guests: 3 };
  const outcomes = await Promise.allSettled(
    [contact.id, other.id].map((contactId) => createBooking({ organizationId, contactId, args })),
  );
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
  assert.equal(await prisma.booking.count({ where: { organizationId } }), 1);
});

test("a retry or a second yes does not book twice", async (t) => {
  const { organizationId, contact } = await setUp(t);
  const args = { service: "Garden Cottage", date: day(5), guests: 2 };
  const first = await createBooking({ organizationId, contactId: contact.id, args, idempotencyKey: "a" });
  const retry = await createBooking({ organizationId, contactId: contact.id, args, idempotencyKey: "a" });
  const again = await createBooking({ organizationId, contactId: contact.id, args, idempotencyKey: "b" });
  assert.equal(retry.booking.id, first.booking.id);
  assert.equal(again.booking.id, first.booking.id);
  assert.equal(again.existing, true);

  // Later, the same request means another room.
  await prisma.booking.update({ where: { id: first.booking.id }, data: { createdAt: new Date(Date.now() - DAY) } });
  const another = await createBooking({ organizationId, contactId: contact.id, args, idempotencyKey: "c" });
  assert.notEqual(another.booking.id, first.booking.id);
});

test("set times: wrong times, past dates and too many people are refused", async (t) => {
  const { organizationId, contact } = await setUp(t);
  const book = (args) =>
    createBooking({ organizationId, contactId: contact.id, args: { service: "Sunset Cruise", date: day(4), guests: 4, ...args } });
  await assert.rejects(book({ time: "09:00" }), /07:00, 17:00/);
  await assert.rejects(book({ time: "17:00", date: day(-2) }), /in the past/);
  await assert.rejects(book({ time: "17:00", date: "2027-02-31" }), /real date/);
  const { booking } = await book({ time: "17:00" });
  assert.equal(booking.total, 3200);
  await assert.rejects(book({ time: "17:00", guests: 3 }), /Only 2 left/);
  await book({ time: "07:00" });
});

test("a customer sees and cancels only their own bookings, and the place is freed", async (t) => {
  const { organizationId, contact } = await setUp(t);
  const other = await prisma.contact.create({ data: { organizationId, waId: "15550019" } });
  const args = { service: "Garden Cottage", date: day(5), guests: 4 };
  const { booking } = await createBooking({ organizationId, contactId: contact.id, args });
  assert.equal((await listContactBookings({ organizationId, contactId: other.id })).length, 0);
  const cancel = (contactId) => cancelBooking({ organizationId, contactId, reference: booking.reference.toLowerCase() });
  await assert.rejects(cancel(other.id), /not found/);
  await cancel(contact.id);
  await assert.rejects(cancel(contact.id), /already cancelled/);
  await createBooking({ organizationId, contactId: other.id, args });
  assert.equal((await listBookings({ organizationId, view: "cancelled" })).length, 1);
});

test("another business can neither see nor confirm a booking", async (t) => {
  const mine = await setUp(t, { ...SETTINGS, autoConfirm: false });
  const theirs = await setUp(t);
  const { booking } = await createBooking({
    organizationId: mine.organizationId,
    contactId: mine.contact.id,
    args: { service: "Garden Cottage", date: day(5), guests: 2 },
  });
  assert.equal(booking.status, "requested");
  await assert.rejects(confirmBooking({ organizationId: theirs.organizationId, bookingId: booking.id }), /not found/);
  assert.equal((await listBookings({ organizationId: theirs.organizationId })).length, 0);
  assert.equal(
    (await confirmBooking({ organizationId: mine.organizationId, bookingId: booking.id })).status,
    "confirmed",
  );
});

test("saving booking settings keeps the other settings and a renamed service's key", async (t) => {
  const { organizationId } = await setUp(t);
  const read = () => prisma.organization.findUnique({ where: { id: organizationId } });
  const before = await read();
  assert.equal(before.settings.timezone, "Asia/Kolkata");
  const services = bookingSettings(before).services.map((service) => ({ ...service, name: `${service.name} New` }));
  await updateBookingSettings({ organizationId, data: { ...SETTINGS, services } });
  assert.equal(bookingSettings(await read()).services[0].key, "garden-cottage");
  await assert.rejects(validateBookingSettings({ enabled: true, services: [] }), /something to book/);
  await assert.rejects(validateBookingSettings({ location: { latitude: "9.6", longitude: "" } }), /longitude/);
  await assert.rejects(validateBookingSettings({ services: [{ name: "Boat", kind: "slot" }] }), /at least one time/);
});

test("with booking off the AI is given none of its tools or facts", () => {
  assert.equal(describeBookings({ settings: null }), "");
  assert.deepEqual([...unavailableBookingTools(null, "whatsapp")].sort(), [
    "cancel_booking",
    "change_booking",
    "check_availability",
    "create_booking",
    "list_my_bookings",
    "send_booking_form",
    "send_location",
    "send_photo",
  ]);
});

test("the pin, the photo and a long list are sent and kept for the inbox", async (t) => {
  const { organizationId, contact, conversation } = await setUp(t);
  const context = { organizationId, contactId: contact.id, conversationId: conversation.id, replyKey: "ai:1" };
  const run = (name, args = {}) => executeTool({ name, args, context, permissions: ["read", "write"] });
  await run("send_location");
  await run("send_location");
  await run("send_photo", { service: "Garden Cottage" });
  await assert.rejects(run("send_photo", { service: "Sunset Cruise" }), /photos of: Garden Cottage/);
  await sendToConversation({ organizationId, conversation, contact, text: "Pick", choices: ["A", "B", "C", "D"] });

  const sent = await prisma.message.findMany({ where: { organizationId }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(sent.map(({ type }) => type), ["location", "image", "interactive"]);
  assert.equal(sent[0].location.latitude, 9.6);
  assert.match(sent[1].text, /5,000 per night/);
  assert.equal(sent[2].interactive.type, "list");
  assert.equal(sent[2].interactive.action.sections[0].rows.length, 4);

  await prisma.conversation.update({ where: { id: conversation.id }, data: { mode: "human" } });
  await assert.rejects(
    executeTool({ name: "send_location", context: { ...context, replyKey: "ai:2" }, permissions: ["write"] }),
    /human owns/,
  );
});

test("options: three or fewer stay short for buttons, more may be longer, ten at most", () => {
  const long = "Cottageswithalakeviewandmore";
  assert.equal(normalizeChoices([long])[0].length <= 20, true);
  assert.equal(normalizeChoices([long, "b", "c", "d"])[0].length, 24);
  assert.equal(normalizeChoices(Array.from({ length: 14 }, (_, i) => `o${i}`)).length, 10);
});

test("the AI reads a filled-in form and a shared location", () => {
  const nfm_reply = { name: "flow", response_json: JSON.stringify({ guests: "2", flow_token: "x" }) };
  assert.equal(contentOf({ direction: "inbound", type: "flow", interactive: { nfm_reply } }), "[Form filled in] guests: 2");
  assert.match(contentOf({ direction: "inbound", type: "location", location: { latitude: 1, longitude: 2 } }), /1, 2/);
});

test("the AI checks, books and answers a filled-in form in one turn", async (t) => {
  const { organizationId, contact, conversation, say } = await setUp(t);
  await addAgent(organizationId, ["check_availability", "create_booking"]);
  const args = { service: "Garden Cottage", date: day(5), guests: 2 };
  await say({ direction: "outbound", text: `Garden Cottage is ₹5,000 for one night from ${Number(day(5).slice(-2))}.` });
  const message = await say({
    type: "flow",
    interactive: { nfm_reply: { name: "flow", response_json: JSON.stringify({ date: args.date, guests: 2 }) } },
  });
  const bodies = [];
  const answers = [() => call("check_availability", args), () => call("create_booking", args), () => words("Booked!")];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return answers[bodies.length - 1]();
  });
  const { ai } = await processInboundEvent({
    type: "FLOW_COMPLETED",
    organizationId,
    conversationId: conversation.id,
    contactId: contact.id,
    messageId: message.id,
    text: "{}",
  });
  assert.equal(ai.replied, true);
  assert.equal(await prisma.booking.count({ where: { organizationId, conversationId: conversation.id } }), 1);
  assert.match(bodies[0].messages[0].content, /Garden Cottage: .*5,000 per night/);
  assert.match(bodies[0].messages.at(-1).content, /Form filled in/);
  const offered = bodies[0].tools.map((tool) => tool.function);
  assert.match(offered.find(({ name }) => name === "check_availability").description, /See what is free/);
});

test("nothing is booked until the customer has been told the total", async (t) => {
  const { organizationId, contact, conversation, say } = await setUp(t);
  const book = (replyKey, args = {}) =>
    executeTool({
      name: "create_booking",
      args: { service: "Sunset Cruise", date: day(5), time: "17:00", guests: 2, ...args },
      context: { organizationId, contactId: contact.id, conversationId: conversation.id, replyKey },
      permissions: ["write"],
    });
  await say({ direction: "outbound", text: "Would you like a Sunset Cruise? It is ₹800 each, or 11,600 for all." });
  await assert.rejects(book("ai:1"), /booked or changed yet.*1,600/);
  await assert.rejects(book("ai:1"), /booked or changed yet/);
  await assert.rejects(book("ai:2", { guests: 3 }), /booked or changed yet.*2,400/);
  assert.equal(await prisma.booking.count({ where: { organizationId } }), 0);

  // Said in Malayalam digits.
  await say({ direction: "outbound", text: `${Number(day(5).slice(-2))}-ന് ആകെ ₹൧,൬൦൦. ബുക്ക് ചെയ്യട്ടെ?` });
  assert.ok((await book("ai:3")).reference);

  // A total spoken only in words still goes through on the next message.
  await assert.rejects(book("ai:4", { guests: 4, time: "07:00", date: day(6) }), /booked or changed yet/);
  await say({ direction: "outbound", text: "Three thousand two hundred in total, shall I?" });
  assert.ok((await book("ai:5", { guests: 4, time: "07:00", date: day(6) })).reference);
});

test("a move at the same price, and a free table, still need the day to be said", async (t) => {
  const { organizationId, contact, conversation, say } = await setUp(t, {
    ...SETTINGS,
    services: [
      ...SETTINGS.services,
      { name: "Dinner", kind: "slot", price: 0, capacity: 4, maxGuests: 6, times: ["19:00"] },
    ],
  });
  const context = (replyKey) => ({ organizationId, contactId: contact.id, conversationId: conversation.id, replyKey });
  const run = (name, replyKey, args) => executeTool({ name, args, context: context(replyKey), permissions: ["write"] });
  const { booking } = await createBooking({
    organizationId,
    contactId: contact.id,
    args: { service: "Garden Cottage", date: day(5), guests: 2 },
  });
  await say({ direction: "outbound", text: "Booked. The total is ₹5,000." });
  const move = { reference: booking.reference, date: day(12) };
  await assert.rejects(run("change_booking", "ai:1", move), /booked or changed yet/);
  assert.equal((await run("change_booking", "ai:2", move)).reference, booking.reference);
  assert.match((await run("change_booking", "ai:3", move)).note, /nothing changed/);

  const dinner = { service: "Dinner", date: day(7), time: "19:00", guests: 2 };
  await assert.rejects(run("create_booking", "ai:4", dinner), /free to reserve/);
  await say({ direction: "outbound", text: `Dinner on ${Number(day(7).slice(-2))} at 7 pm, free to reserve. Shall I?` });
  assert.ok((await run("create_booking", "ai:5", dinner)).reference);
});

test("bold is written the way each app shows it", () => {
  assert.equal(plainBold("Your reference is **KEJDF4**.", "whatsapp"), "Your reference is *KEJDF4*.");
  assert.equal(plainBold("Your reference is **KEJDF4**.", "instagram"), "Your reference is KEJDF4.");
});

test("an AI that keeps calling tools is made to answer, and silence goes to a person", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  await addAgent(organizationId, ["check_availability"]);
  const message = await say({ text: "what is free?" });
  const choices = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    choices.push(JSON.parse(init.body).tool_choice);
    return call("check_availability", { date: day(3) });
  });
  await assert.rejects(
    runAgentForConversation({ organizationId, conversationId: conversation.id, triggerMessageId: message.id }),
    /wrote no answer/,
  );
  assert.deepEqual(choices, ["auto", "auto", "auto", "auto", "auto", "none"]);
});

test("a blank reply after a tool is asked for again, without the opening buttons", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  const agent = await addAgent(organizationId, ["check_availability"]);
  await prisma.aIAgent.update({ where: { id: agent.id }, data: { settings: { openingChoices: ["Prices"] } } });
  const message = await say({ text: "what is free?" });
  const answers = [call("check_availability", { date: day(3) }), words(""), words("Two rooms are free.")];
  t.mock.method(globalThis, "fetch", async () => answers.shift());
  const result = await runAgentForConversation({
    organizationId,
    conversationId: conversation.id,
    triggerMessageId: message.id,
  });
  assert.equal(result.text, "Two rooms are free.");
  const sent = await prisma.message.findUnique({ where: { id: result.messageId } });
  assert.equal(sent.type, "text");
});

test("a blank on the very last step still gets another turn", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  await addAgent(organizationId, ["check_availability"]);
  const message = await say({ text: "what is free?" });
  let turn = 0;
  t.mock.method(globalThis, "fetch", async () => {
    turn += 1;
    return turn < 6 ? call("check_availability", { date: day(3) }) : words(turn === 6 ? "" : "Two rooms.");
  });
  const result = await runAgentForConversation({
    organizationId,
    conversationId: conversation.id,
    triggerMessageId: message.id,
  });
  assert.deepEqual([result.text, turn], ["Two rooms.", 7]);
});

test("a greeting keeps its opening buttons even when the AI looks something up", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  const agent = await addAgent(organizationId, ["get_contact"]);
  await prisma.aIAgent.update({ where: { id: agent.id }, data: { settings: { openingChoices: ["Prices"] } } });
  const message = await say({ text: "Hi" });
  const answers = [call("get_contact"), words("Welcome!")];
  t.mock.method(globalThis, "fetch", async () => answers.shift());
  const { messageId } = await runAgentForConversation({
    organizationId,
    conversationId: conversation.id,
    triggerMessageId: message.id,
  });
  assert.equal((await prisma.message.findUnique({ where: { id: messageId } })).type, "interactive");
});

test("when the AI breaks, the chat goes quietly to a person", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  await addAgent(organizationId, []);
  const message = await say({ text: "hello there" });
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { message: "bad" } }, { status: 400 }));
  const run = () => handleInboundWithAgent({ organizationId, conversationId: conversation.id, messageId: message.id });
  assert.equal((await run()).handedOff, true);
  await run();
  const sent = await prisma.message.findMany({ where: { organizationId, direction: "outbound" } });
  assert.equal(sent.length, 0);
  assert.equal((await prisma.conversation.findUnique({ where: { id: conversation.id } })).mode, "human");
});

test("moving a booking keeps its reference, checks space and does nothing twice", async (t) => {
  const { organizationId, contact } = await setUp(t);
  const mine = { organizationId, contactId: contact.id };
  const stay = { service: "Garden Cottage", nights: 2, guests: 2 };
  const { booking } = await createBooking({ ...mine, args: { ...stay, date: day(5) } });
  await createBooking({ ...mine, args: { ...stay, date: day(10), guests: 4 } });
  const move = (args) => changeBooking({ ...mine, args: { reference: booking.reference.toLowerCase(), ...args } });

  // Its own nights do not stand in the way.
  const moved = await move({ date: day(6) });
  assert.equal(moved.booking.reference, booking.reference);
  assert.equal(moved.changed, true);
  assert.equal((await move({ date: day(6) })).changed, false);
  await assert.rejects(move({ date: day(9) }), /Fully booked/);
  const bigger = await move({ guests: 3, nights: 1 });
  assert.deepEqual([bigger.booking.units, Number(bigger.booking.total)], [2, 10000]);
  assert.equal(await prisma.booking.count({ where: { organizationId } }), 2);

  const other = await prisma.contact.create({ data: { organizationId, waId: "15550019" } });
  await assert.rejects(changeBooking({ ...mine, contactId: other.id, args: { reference: booking.reference } }), /not found/);

  const cruise = await createBooking({ ...mine, args: { service: "Sunset Cruise", date: day(5), time: "17:00", guests: 6 } });
  const early = await changeBooking({ ...mine, args: { reference: cruise.booking.reference, time: "07:00", guests: 5 } });
  assert.deepEqual([early.booking.units, Number(early.booking.total)], [5, 4000]);
});

test("a hand-off is quiet, whatever the AI wrote, and waits for the team", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  await addAgent(organizationId, []);
  await prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } });
  const message = await say({ text: "a wedding for 80 people" });
  let turn = 0;
  t.mock.method(globalThis, "fetch", async () => ((turn += 1) === 1 ? call("handoff_to_human", { reason: "Wedding" }) : words("I told the team.")));
  const result = await runAgentForConversation({
    organizationId,
    conversationId: conversation.id,
    triggerMessageId: message.id,
  });
  assert.deepEqual([result.replied, turn], [false, 1]);
  assert.equal(await prisma.message.count({ where: { organizationId, direction: "outbound" } }), 0);
  const { total, chats } = await listWaiting({ organizationId });
  assert.deepEqual([total, chats[0].id, chats[0].reason], [1, conversation.id, "Wedding"]);

});

test("the booking form is sent when one is set up", async (t) => {
  const { organizationId, contact, conversation } = await setUp(t, { ...SETTINGS, formId: "123" });
  await executeTool({
    name: "send_booking_form",
    context: { organizationId, contactId: contact.id, conversationId: conversation.id, replyKey: "ai:1" },
    permissions: ["write"],
  });
  const sent = await prisma.message.findFirst({ where: { organizationId } });
  assert.equal(sent.interactive.action.parameters.flow_id, "123");
});

test("Malayalam words stay whole and match in their longer forms", () => {
  assert.deepEqual(tokenize("മുറി വാടക"), ["മുറി", "വാടക"]);
  const doc = { title: "Rooms", tags: ["മുറി", "cottage"], body: "" };
  assert.ok(scoreDoc(doc, tokenize("മുറിയുടെ വാടക")) > 0);
  assert.ok(scoreDoc(doc, tokenize("cottages")) > 0);
  assert.equal(scoreDoc(doc, tokenize("pool")), 0);
});

test("a booking made just before stepping aside is still confirmed", async (t) => {
  const { organizationId, conversation, say } = await setUp(t);
  await addAgent(organizationId, ["create_booking"]);
  const stay = { service: "Garden Cottage", date: day(4), nights: 1, guests: 2 };
  const run = (message) =>
    runAgentForConversation({ organizationId, conversationId: conversation.id, triggerMessageId: message.id });
  // The first ask only quotes; booking needs a yes in a later message.
  let answers = [call("create_booking", stay), words("5000. Shall I book it?")];
  t.mock.method(globalThis, "fetch", async () => answers.shift());
  await run(await say({ text: "Book the cottage" }));
  answers = [call("create_booking", stay), call("handoff_to_human"), words("Your cottage is booked.")];
  const result = await run(await say({ text: "Yes, and I need to talk to someone" }));
  assert.deepEqual([result.replied, result.text], [true, "Your cottage is booked."]);
  assert.equal((await prisma.conversation.findUnique({ where: { id: conversation.id } })).mode, "human");
});
