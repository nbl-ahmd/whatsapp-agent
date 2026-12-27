import { cancelBooking, confirmBooking, describeBooking, listBookings, tellCustomer } from "../services/bookings/service.js";
import { bookingSettings, updateBookingSettings } from "../services/bookings/settings.js";
import { getOrganization } from "../services/organizations/service.js";
import { organizationTimezone } from "../lib/timezone.js";
import { ok } from "../utils/http.js";

const actor = (req) => ({ organizationId: req.auth.organizationId, userId: req.auth.userId, req });

export async function index(req, res) {
  const { organizationId } = req.auth;
  const [bookings, organization] = await Promise.all([
    listBookings({ organizationId, view: req.query.view }),
    getOrganization({ organizationId }),
  ]);
  return ok(res, {
    bookings,
    timezone: organizationTimezone(organization),
    enabled: bookingSettings(organization).enabled,
  });
}

export async function settings(req, res) {
  return ok(res, { settings: bookingSettings(await getOrganization({ organizationId: req.auth.organizationId })) });
}

export async function updateSettings(req, res) {
  return ok(res, { settings: await updateBookingSettings({ ...actor(req), data: req.body ?? {} }) });
}

async function announce(req, booking, words) {
  const zone = organizationTimezone(await getOrganization({ organizationId: req.auth.organizationId }));
  const facts = describeBooking(booking, zone);
  return tellCustomer({
    booking,
    text: `Your booking ${facts.reference} (${facts.service}, ${facts.checkIn ?? facts.when}) ${words}.`,
  });
}

export async function confirm(req, res) {
  const booking = await confirmBooking({ ...actor(req), bookingId: req.params.id });
  return ok(res, { booking, told: await announce(req, booking, "is confirmed") });
}

export async function cancel(req, res) {
  const booking = await cancelBooking({ ...actor(req), bookingId: req.params.id });
  return ok(res, { booking, told: await announce(req, booking, "has been cancelled") });
}
