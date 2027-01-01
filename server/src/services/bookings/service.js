import { randomInt } from "node:crypto";
import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { AD_RESULT, recordAdResult } from "../whatsapp/ads.js";
import { localDate, organizationTimezone, zonedInstant } from "../../lib/timezone.js";
import { asInt, asString } from "../../lib/validate.js";
import { sendToConversation } from "../messages/outbound.js";
import { cancelReminder, createReminder } from "../reminders/service.js";
import { bookingSettings, findService, money } from "./settings.js";

/**
 * Bookings. Prices, free places and dates are always worked out here, never by
 * the AI, and the check and the write happen under one lock so the last room
 * cannot be sold twice.
 */

const HOLDING = ["requested", "confirmed"];
const DAY_MS = 24 * 60 * 60_000;
const MAX_AHEAD_DAYS = 366;
const MAX_NIGHTS = 30;
const REPEAT_MS = 10 * 60_000;

function asDate(value, field) {
  const text = asString(value, field, { required: true, max: 10 });
  const date = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new ValidationError(`${field} must be a real date written YYYY-MM-DD`);
  }
  return text;
}

/** With its weekday, because the AI is unreliable at working that out. */
const spoken = (date) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(",", "");

const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

async function loadOrganization(organizationId, client = prisma) {
  const organization = await client.organization.findUnique({ where: { id: organizationId } });
  const settings = bookingSettings(organization);
  if (!settings.enabled) throw new ValidationError("Booking is switched off");
  return { organization, settings, zone: organizationTimezone(organization) };
}

function requireService(settings, wanted) {
  const service = findService(settings, wanted);
  if (service) return service;
  throw new ValidationError(`Choose one of: ${settings.services.map(({ name }) => name).join(", ")}`);
}

/** Turn what was asked for into exact times, units and a price. */
function plan({ settings, zone, service, args, now }) {
  const date = asDate(args.date, "date");
  const today = localDate(zone, now);
  if (date < today) throw new ValidationError(`${date} is in the past. Today is ${today}`);
  if (date > addDays(today, MAX_AHEAD_DAYS)) throw new ValidationError("Bookings open one year ahead");
  const guests = asInt(args.guests, "guests", { min: 1, max: 500, fallback: 1 });

  if (service.kind === "stay") {
    const nights = asInt(args.nights, "nights", { min: 1, max: MAX_NIGHTS, fallback: 1 });
    const units = asInt(args.units, "units", { min: 1, max: 1000, fallback: Math.ceil(guests / service.maxGuests) });
    requireRoom(service, guests, units);
    return {
      date,
      nights,
      guests,
      units,
      startAt: zonedInstant(date, settings.checkIn, zone),
      endAt: zonedInstant(addDays(date, nights), settings.checkOut, zone),
      spans: Array.from({ length: nights }, (_, index) => ({
        from: zonedInstant(addDays(date, index), settings.checkIn, zone),
        to: zonedInstant(addDays(date, index + 1), settings.checkOut, zone),
      })),
      total: service.price * units * nights,
    };
  }

  const units = service.perPerson
    ? guests
    : asInt(args.units, "units", { min: 1, max: 1000, fallback: Math.ceil(guests / service.maxGuests) });
  if (!service.perPerson) requireRoom(service, guests, units);
  return { date, guests, units, total: service.price * units };
}

function requireRoom(service, guests, units) {
  if (guests > units * service.maxGuests) {
    throw new ValidationError(
      `${service.name} takes up to ${service.maxGuests} guests each, so ${guests} guests need ${Math.ceil(guests / service.maxGuests)}`,
    );
  }
}

function overlapping(client, { organizationId, service, from, to, exceptId }) {
  return client.booking.findMany({
    where: {
      organizationId,
      serviceKey: service.key,
      status: { in: HOLDING },
      ...(exceptId ? { id: { not: exceptId } } : {}),
      startAt: { lt: to },
      endAt: { gt: from },
    },
    select: { startAt: true, endAt: true, units: true },
  });
}

/** Places left: for a stay, on its fullest night. */
async function freeForStay(client, { organizationId, service, wanted, exceptId }) {
  const taken = await overlapping(client, { organizationId, service, from: wanted.startAt, to: wanted.endAt, exceptId });
  const fullest = Math.max(
    ...wanted.spans.map(({ from, to }) =>
      taken.filter((row) => row.startAt < to && row.endAt > from).reduce((sum, row) => sum + row.units, 0),
    ),
  );
  return Math.max(0, service.capacity - fullest);
}

async function freeForSlot(client, { organizationId, service, startAt, exceptId }) {
  const { _sum } = await client.booking.aggregate({
    where: {
      organizationId,
      serviceKey: service.key,
      status: { in: HOLDING },
      startAt,
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    _sum: { units: true },
  });
  return Math.max(0, service.capacity - (_sum.units ?? 0));
}

async function availabilityOf({ organizationId, settings, zone, service, args, now }) {
  const wanted = plan({ settings, zone, service, args, now });
  const common = {
    service: service.name,
    date: wanted.date,
    day: spoken(wanted.date),
    guests: wanted.guests,
    total: money(wanted.total, settings.currency),
  };
  if (service.kind === "stay") {
    const left = await freeForStay(prisma, { organizationId, service, wanted });
    return {
      ...common,
      nights: wanted.nights,
      checkOut: spoken(addDays(wanted.date, wanted.nights)),
      units: wanted.units,
      available: left >= wanted.units,
      left,
    };
  }
  const times = [];
  for (const time of service.times) {
    const startAt = zonedInstant(wanted.date, time, zone);
    const left = startAt > now ? await freeForSlot(prisma, { organizationId, service, startAt }) : 0;
    times.push({ time, available: left >= wanted.units, left });
  }
  return { ...common, times, available: times.some((entry) => entry.available) };
}

/** One service, or everything on offer that day when none is named. */
export async function checkAvailability({ organizationId, args = {}, now = new Date() }) {
  const { settings, zone } = await loadOrganization(organizationId);
  if (args.service) {
    const service = requireService(settings, args.service);
    return { results: [await availabilityOf({ organizationId, settings, zone, service, args, now })] };
  }
  const results = [];
  for (const service of settings.services) {
    // Asking for nights means a stay; the rest would only be noise.
    if (args.nights && service.kind !== "stay") continue;
    results.push(await availabilityOf({ organizationId, settings, zone, service, args: { ...args, units: undefined }, now }));
  }
  return { results };
}

/** What a booking would be and cost, without checking that it is free. */
export async function quoteBooking({ organizationId, args = {}, now = new Date() }) {
  const { settings, zone } = await loadOrganization(organizationId);
  return quote({ settings, zone, service: requireService(settings, args.service), args, now });
}

function quote({ settings, zone, service, args, now }) {
  const wanted = plan({ settings, zone, service, args, now });
  const parts = [
    `${wanted.units > 1 && !service.perPerson ? `${wanted.units} x ` : ""}${service.name}`,
    wanted.nights ? `${spoken(wanted.date)} to ${spoken(addDays(wanted.date, wanted.nights))}` : spoken(wanted.date),
    wanted.nights ? null : args.time,
    `${wanted.guests} guest${wanted.guests === 1 ? "" : "s"}`,
    wanted.total ? `total ${money(wanted.total, settings.currency)}` : "free to reserve",
  ];
  return { total: wanted.total, date: wanted.date, summary: parts.filter(Boolean).join(", ") };
}

// No letters or digits that sound or look alike when read out.
const ALPHABET = "ACDEFHJKMNPRTWXY34679";
const newReference = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

export async function createBooking({
  organizationId,
  contactId,
  conversationId = null,
  args = {},
  idempotencyKey = null,
  actor = "ai",
  now = new Date(),
}) {
  const guestName = asString(args.name, "name", { max: 120 });
  const notes = asString(args.notes, "notes", { max: 500 });

  const result = await prisma.$transaction(async (tx) => {
    // One booking at a time per business, so two people cannot take the last place.
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
    if (idempotencyKey) {
      const earlier = await tx.booking.findUnique({
        where: { organizationId_idempotencyKey: { organizationId, idempotencyKey } },
      });
      if (earlier) return { booking: earlier, existing: true };
    }

    const { settings, zone } = await loadOrganization(organizationId, tx);
    const service = requireService(settings, args.service);
    const wanted = plan({ settings, zone, service, args, now });
    let { startAt, endAt } = wanted;
    let left;
    if (service.kind === "stay") {
      left = await freeForStay(tx, { organizationId, service, wanted });
    } else {
      if (!service.times.includes(args.time)) {
        throw new ValidationError(`${service.name} starts at: ${service.times.join(", ")}`);
      }
      startAt = zonedInstant(wanted.date, args.time, zone);
      endAt = new Date(startAt.getTime() + service.durationMinutes * 60_000);
      if (startAt <= now) throw new ValidationError("That time has already passed today");
      left = await freeForSlot(tx, { organizationId, service, startAt });
    }

    // A second "yes" must not book the same thing again. Asking for another one
    // later is a real wish.
    const same = await tx.booking.findFirst({
      where: {
        organizationId,
        contactId,
        serviceKey: service.key,
        startAt,
        endAt,
        units: wanted.units,
        guests: wanted.guests,
        status: { in: HOLDING },
        createdAt: { gt: new Date(Date.now() - REPEAT_MS) },
      },
    });
    if (same) return { booking: same, existing: true };
    if (left < wanted.units) {
      throw new ConflictError(left ? `Only ${left} left for that date` : "Fully booked for that date");
    }

    const booking = await tx.booking.create({
      data: {
        organizationId,
        contactId,
        conversationId,
        reference: newReference(),
        serviceKey: service.key,
        serviceName: service.name,
        kind: service.kind,
        startAt,
        endAt,
        units: wanted.units,
        guests: wanted.guests,
        total: wanted.total,
        currency: settings.currency,
        guestName,
        notes,
        status: settings.autoConfirm ? "confirmed" : "requested",
        idempotencyKey,
      },
    });
    return { booking, existing: false };
  });

  if (!result.existing) {
    await recordAudit({
      organizationId,
      actorType: actor,
      action: "booking.created",
      entityType: "Booking",
      entityId: result.booking.id,
      metadata: { reference: result.booking.reference, service: result.booking.serviceKey },
    });
    if (result.booking.status === "confirmed") await scheduleReminder(result.booking);
    await recordAdResult({ organizationId, contactId, event: AD_RESULT.BOOKING, key: `booking:${result.booking.id}` });
  }
  return result;
}

/** The booking as it stands, with only what the customer wants changed. */
function changedArgs({ booking, service, zone, args }) {
  const from = localDate(zone, booking.startAt);
  const clock = { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const guests = args.guests ?? booking.guests;
  return {
    date: args.date ?? from,
    guests,
    // More or fewer guests may need another number of rooms.
    ...(guests === booking.guests && !service.perPerson ? { units: booking.units } : {}),
    ...(booking.kind === "stay"
      ? { nights: args.nights ?? Math.round((Date.parse(localDate(zone, booking.endAt)) - Date.parse(from)) / DAY_MS) }
      : { time: args.time ?? new Intl.DateTimeFormat("en-GB", clock).format(booking.startAt) }),
  };
}

async function findForChange(client, { organizationId, contactId, args, now }) {
  const { settings, zone } = await loadOrganization(organizationId, client);
  const booking = await client.booking.findFirst({
    where: { organizationId, contactId, reference: String(args.reference ?? "").trim().toUpperCase() },
  });
  if (!booking) throw new NotFoundError("Booking not found");
  if (!HOLDING.includes(booking.status)) throw new ConflictError(`This booking is already ${booking.status}`);
  if (booking.startAt <= now) throw new ConflictError("This booking has already started");
  const service = settings.services.find(({ key }) => key === booking.serviceKey);
  if (!service || service.kind !== booking.kind) throw new ConflictError("This can no longer be changed here");
  return { settings, zone, booking, service, wantedArgs: changedArgs({ booking, service, zone, args }) };
}

/** What a changed booking would be and cost. */
export async function quoteChange({ organizationId, contactId, args = {}, now = new Date() }) {
  const { wantedArgs, ...rest } = await findForChange(prisma, { organizationId, contactId, args, now });
  return quote({ ...rest, args: wantedArgs, now });
}

/** Move a booking to other dates, times or guests. It keeps its reference. */
export async function changeBooking({ organizationId, contactId, args = {}, actor = "ai", now = new Date() }) {
  const { before, booking } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
    const { settings, zone, booking: before, service, wantedArgs } = await findForChange(tx, {
      organizationId,
      contactId,
      args,
      now,
    });
    const wanted = plan({ settings, zone, service, args: wantedArgs, now });
    let { startAt, endAt } = wanted;
    const search = { organizationId, service, exceptId: before.id };
    let left;
    if (service.kind === "stay") {
      left = await freeForStay(tx, { ...search, wanted });
    } else {
      if (!service.times.includes(wantedArgs.time)) {
        throw new ValidationError(`${service.name} starts at: ${service.times.join(", ")}`);
      }
      startAt = zonedInstant(wanted.date, wantedArgs.time, zone);
      endAt = new Date(startAt.getTime() + service.durationMinutes * 60_000);
      if (startAt <= now) throw new ValidationError("That time has already passed today");
      left = await freeForSlot(tx, { ...search, startAt });
    }
    const same =
      +startAt === +before.startAt &&
      +endAt === +before.endAt &&
      wanted.units === before.units &&
      wanted.guests === before.guests;
    if (same) return { before, booking: before };
    if (left < wanted.units) {
      throw new ConflictError(left ? `Only ${left} left for that date` : "Fully booked for that date");
    }
    const booking = await tx.booking.update({
      where: { id: before.id },
      data: {
        startAt,
        endAt,
        units: wanted.units,
        guests: wanted.guests,
        total: wanted.total,
        currency: settings.currency,
        status: settings.autoConfirm ? before.status : "requested",
        reminderId: null,
      },
    });
    return { before, booking };
  });
  if (booking === before) return { booking, changed: false };

  if (before.reminderId) await cancelReminder({ organizationId, reminderId: before.reminderId }).catch(() => null);
  await recordAudit({
    organizationId,
    actorType: actor,
    action: "booking.changed",
    entityType: "Booking",
    entityId: booking.id,
    metadata: { reference: booking.reference, from: before.startAt, to: booking.startAt },
  });
  if (booking.status === "confirmed") await scheduleReminder(booking);
  return { booking, changed: true };
}

/**
 * The day before, WhatsApp accepts only an approved template, so without one
 * chosen in the settings there is no reminder. Never fails the booking.
 */
async function scheduleReminder(booking) {
  try {
    const organization = await prisma.organization.findUnique({ where: { id: booking.organizationId } });
    const { reminderTemplate, reminderLanguage } = bookingSettings(organization);
    const sendAt = new Date(booking.startAt.getTime() - DAY_MS);
    if (!reminderTemplate || !booking.conversationId || sendAt <= new Date()) return;
    const conversation = await prisma.conversation.findUnique({
      where: { id: booking.conversationId },
      include: { phoneNumber: true },
    });
    if (!conversation?.phoneNumber) return;
    const reminder = await createReminder({
      organizationId: booking.organizationId,
      contactId: booking.contactId,
      data: {
        type: "template",
        phoneNumberId: conversation.phoneNumber.phoneNumberId,
        templateName: reminderTemplate,
        language: reminderLanguage,
        sendAt: sendAt.toISOString(),
      },
    });
    await prisma.booking.update({ where: { id: booking.id }, data: { reminderId: reminder.id } });
  } catch (error) {
    logger.warn("Booking reminder not scheduled", { bookingId: booking.id, error: error.message });
  }
}

async function changeStatus({ organizationId, where, from, to, actor, userId = null, req = null }) {
  const booking = await prisma.booking.findFirst({ where: { organizationId, ...where } });
  if (!booking) throw new NotFoundError("Booking not found");
  const { count } = await prisma.booking.updateMany({
    where: { id: booking.id, status: { in: from } },
    data: { status: to },
  });
  if (!count) throw new ConflictError(`This booking is already ${booking.status}`);
  await recordAudit({
    organizationId,
    userId,
    actorType: actor,
    action: `booking.${to}`,
    entityType: "Booking",
    entityId: booking.id,
    metadata: { reference: booking.reference },
    req,
  });
  return { ...booking, status: to };
}

export async function confirmBooking({ organizationId, bookingId, userId = null, req = null }) {
  const booking = await changeStatus({
    organizationId,
    where: { id: bookingId },
    from: ["requested"],
    to: "confirmed",
    actor: "user",
    userId,
    req,
  });
  await scheduleReminder(booking);
  return booking;
}

/** `contactId` limits a customer to their own bookings. */
export async function cancelBooking({ organizationId, bookingId, contactId, reference, actor = "user", userId = null, req = null }) {
  const booking = await changeStatus({
    organizationId,
    where: bookingId ? { id: bookingId } : { contactId, reference: String(reference ?? "").trim().toUpperCase() },
    from: HOLDING,
    to: "cancelled",
    actor,
    userId,
    req,
  });
  if (booking.reminderId) {
    await cancelReminder({ organizationId, reminderId: booking.reminderId }).catch(() => null);
  }
  return booking;
}

/** Plain facts about a booking, for the AI and for messages. */
export function describeBooking(booking, zone) {
  const show = (date, options) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options }).format(date);
  const day = { weekday: "short", day: "numeric", month: "short", year: "numeric" };
  const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  return {
    reference: booking.reference,
    status: booking.status,
    service: booking.serviceName,
    ...(booking.kind === "stay"
      ? {
          checkIn: `${show(booking.startAt, day)}, from ${show(booking.startAt, clock)}`,
          checkOut: `${show(booking.endAt, day)}, by ${show(booking.endAt, clock)}`,
        }
      : { when: `${show(booking.startAt, day)}, ${show(booking.startAt, clock)}` }),
    units: booking.units,
    guests: booking.guests,
    total: money(booking.total, booking.currency),
  };
}

/** Tell the customer in their chat. False when WhatsApp's 24 hours are over. */
export async function tellCustomer({ booking, text }) {
  if (!booking.conversationId) return false;
  try {
    const conversation = await prisma.conversation.findFirst({
      where: { id: booking.conversationId, organizationId: booking.organizationId },
      include: { contact: true },
    });
    const recent = await prisma.message.count({
      where: {
        conversationId: booking.conversationId,
        direction: "inbound",
        timestamp: { gt: new Date(Date.now() - DAY_MS) },
      },
    });
    if (!conversation || !recent) return false;
    await sendToConversation({
      organizationId: booking.organizationId,
      conversation,
      contact: conversation.contact,
      typedByPerson: true,
      text,
      idempotencyKey: `booking:${booking.id}:${booking.status}`,
    });
    return true;
  } catch (error) {
    logger.warn("Customer not told about booking", { bookingId: booking.id, error: error.message });
    return false;
  }
}

export function listContactBookings({ organizationId, contactId }) {
  return prisma.booking.findMany({
    where: { organizationId, contactId, status: { in: HOLDING }, endAt: { gt: new Date() } },
    orderBy: { startAt: "asc" },
    take: 10,
  });
}

const VIEWS = {
  upcoming: (now) => ({ where: { status: { in: HOLDING }, endAt: { gt: now } }, orderBy: { startAt: "asc" } }),
  past: (now) => ({ where: { status: { in: HOLDING }, endAt: { lte: now } }, orderBy: { startAt: "desc" } }),
  cancelled: () => ({ where: { status: "cancelled" }, orderBy: { updatedAt: "desc" } }),
};

export function listBookings({ organizationId, view }) {
  const { where, orderBy } = (Object.hasOwn(VIEWS, view ?? "") ? VIEWS[view] : VIEWS.upcoming)(new Date());
  return prisma.booking.findMany({
    where: { organizationId, ...where },
    orderBy,
    take: 200,
    include: { contact: { select: { id: true, name: true, profileName: true, waId: true, phone: true, instagramId: true } } },
  });
}
