import { prisma } from "../../db/prisma.js";
import { recordAudit } from "../../lib/audit.js";
import { ValidationError } from "../../lib/errors.js";
import { assertPublicUrl } from "../../lib/publicUrl.js";
import { asBoolean, asEnum, asInt, asString } from "../../lib/validate.js";
import { requireLocation } from "../messages/outbound.js";

/**
 * What a business offers for booking. It lives in the organization's settings:
 * a short list edited in one form.
 *
 * A "stay" is booked by the night. A "slot" is booked at one of its set times.
 */

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_SERVICES = 20;

const DEFAULTS = Object.freeze({
  enabled: false,
  autoConfirm: true,
  currency: "INR",
  checkIn: "14:00",
  checkOut: "11:00",
  location: null,
  formId: null,
  reminderTemplate: null,
  reminderLanguage: "en_US",
  services: [],
});

export function bookingSettings(organization) {
  return { ...DEFAULTS, ...(organization?.settings?.bookings ?? {}) };
}

function asTime(value, field) {
  const time = asString(value, field, { required: true, max: 5 });
  if (!TIME.test(time)) throw new ValidationError(`${field} must be a time such as 14:00`);
  return time;
}

function slug(name) {
  return name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

async function asService(value, index, taken) {
  const field = `services[${index}]`;
  if (!value || typeof value !== "object") throw new ValidationError(`${field} must be an object`);
  const name = asString(value.name, `${field}.name`, { required: true, max: 60 });
  // The key ties bookings to their service, so a rename must keep it.
  const key = asString(value.key, `${field}.key`, { max: 60 }) ?? slug(name);
  if (!key || taken.has(key)) throw new ValidationError(`"${name}" is listed twice`);
  taken.add(key);

  const kind = asEnum(value.kind, `${field}.kind`, ["stay", "slot"], { required: true });
  const times = kind === "slot" ? [...new Set((value.times ?? []).map((time) => asTime(time, `${name} times`)))].sort() : [];
  if (kind === "slot" && !times.length) throw new ValidationError(`Add at least one time for "${name}"`);
  const photo = asString(value.photo, `${name} photo`, { max: 500 });
  if (photo) await assertPublicUrl(photo, `${name} photo`);

  return {
    key,
    name,
    kind,
    times,
    description: asString(value.description, `${name} description`, { max: 300 }),
    price: asInt(value.price, `${name} price`, { min: 0, max: 10_000_000, fallback: 0 }),
    perPerson: kind === "slot" && (asBoolean(value.perPerson, `${name} perPerson`) ?? false),
    capacity: asInt(value.capacity, `${name} number available`, { min: 1, max: 1000, fallback: 1 }),
    maxGuests: asInt(value.maxGuests, `${name} guests`, { min: 1, max: 100, fallback: 2 }),
    durationMinutes: asInt(value.durationMinutes, `${name} length`, { min: 5, max: 1440, fallback: 60 }),
    photo,
  };
}

export async function validateBookingSettings(data = {}) {
  if (!Array.isArray(data.services ?? [])) throw new ValidationError("services must be a list");
  if ((data.services ?? []).length > MAX_SERVICES) {
    throw new ValidationError(`Add at most ${MAX_SERVICES} services`);
  }
  const taken = new Set();
  const services = [];
  for (const [index, service] of (data.services ?? []).entries()) {
    services.push(await asService(service, index, taken));
  }
  const enabled = asBoolean(data.enabled, "enabled") ?? false;
  if (enabled && !services.length) throw new ValidationError("Add something to book first");

  const place = data.location;
  const hasPlace = place && [place.latitude, place.longitude].some((value) => value !== "" && value != null);
  if (hasPlace && [place.latitude, place.longitude].some((value) => value === "" || value == null)) {
    throw new ValidationError("A location needs a latitude and a longitude");
  }

  return {
    enabled,
    autoConfirm: asBoolean(data.autoConfirm, "autoConfirm") ?? true,
    currency: (asString(data.currency, "currency", { max: 3, min: 3 }) ?? DEFAULTS.currency).toUpperCase(),
    checkIn: asTime(data.checkIn ?? DEFAULTS.checkIn, "Check-in"),
    checkOut: asTime(data.checkOut ?? DEFAULTS.checkOut, "Check-out"),
    location: hasPlace ? requireLocation(place) : null,
    formId: asString(data.formId, "formId", { max: 128 }),
    reminderTemplate: asString(data.reminderTemplate, "reminderTemplate", { max: 512 }),
    reminderLanguage: asString(data.reminderLanguage, "reminderLanguage", { max: 16 }) ?? DEFAULTS.reminderLanguage,
    services,
  };
}

export async function updateBookingSettings({ organizationId, data, userId = null, req = null }) {
  const saved = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  // Anything not sent keeps its saved value.
  const bookings = await validateBookingSettings({ ...bookingSettings(saved), ...data });
  await prisma.$transaction(async (tx) => {
    // Locked, because other settings live in the same column.
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
    const { settings } = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { settings: true },
    });
    await tx.organization.update({
      where: { id: organizationId },
      data: { settings: { ...(settings ?? {}), bookings } },
    });
  });
  await recordAudit({
    organizationId,
    userId,
    action: "bookings.settings_updated",
    entityType: "Organization",
    entityId: organizationId,
    metadata: { enabled: bookings.enabled, services: bookings.services.length },
    req,
  });
  return bookings;
}

export function findService(settings, wanted) {
  const text = String(wanted ?? "").trim().toLowerCase();
  if (!text) return null;
  const exact = settings.services.find((service) => service.key === text || service.name.toLowerCase() === text);
  if (exact) return exact;
  const close = settings.services.filter((service) => {
    const name = service.name.toLowerCase();
    return name.includes(text) || text.includes(name);
  });
  return close.length === 1 ? close[0] : null;
}

export function money(amount, currency) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
}

/** "₹800 per person", "₹5,500 per night", or "free to reserve". */
export function priceText(service, currency) {
  if (!service.price) return "free to reserve";
  const per = service.kind === "stay" ? "night" : service.perPerson ? "person" : "booking";
  return `${money(service.price, currency)} per ${per}`;
}

/** What the AI must know before it can talk about booking. */
export function describeBookings(organization) {
  const settings = bookingSettings(organization);
  if (!settings.enabled) return "";
  const lines = settings.services.map((service) => {
    const price = priceText(service, settings.currency);
    const facts =
      service.kind === "stay"
        ? `${price}, up to ${service.maxGuests} guests each`
        : `${price}${service.perPerson ? "" : `, up to ${service.maxGuests} guests`}, starts at ${service.times.join(", ")}, ${service.durationMinutes} minutes`;
    return `- ${service.name}: ${facts}.${service.description ? ` ${service.description}` : ""}`;
  });
  const stays = settings.services.some((service) => service.kind === "stay");
  return [
    "## What can be booked (current prices)",
    ...lines,
    ...(stays ? [`Check-in from ${settings.checkIn}, check-out by ${settings.checkOut}.`] : []),
    "Never say something is free, booked or cancelled unless a tool just told you so. To book: call check_availability, tell the customer the dates, guests and total it returned, and ask them to confirm. Call create_booking only after they say yes to exactly that. Then give them the reference. To move a booking, use change_booking; never cancel and book again.",
    ...(settings.autoConfirm ? [] : ["The team confirms each booking, so say it is requested, not confirmed."]),
  ].join("\n");
}

/** Booking tools that would have nothing to work with for this business. */
export function unavailableBookingTools(organization, channel) {
  const settings = bookingSettings(organization);
  const missing = new Set();
  if (!settings.enabled) {
    for (const name of ["check_availability", "create_booking", "change_booking", "list_my_bookings", "cancel_booking"]) missing.add(name);
  }
  if (!settings.enabled || !settings.formId || channel !== "whatsapp") missing.add("send_booking_form");
  if (!settings.location) missing.add("send_location");
  if (!settings.services.some((service) => service.photo)) missing.add("send_photo");
  return missing;
}
