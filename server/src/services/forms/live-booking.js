import { prisma } from "../../db/prisma.js";
import { localDate, organizationTimezone } from "../../lib/timezone.js";
import { AppError, ValidationError } from "../../lib/errors.js";
import { bookingSettings } from "../bookings/settings.js";
import { checkAvailability, createBooking, describeBooking } from "../bookings/service.js";

/**
 * The form that shows free times and books one. WhatsApp asks us for each screen and
 * waits at most ten seconds, so this reads our own database and nothing else.
 *
 * Who is booking comes from the form's token. Nothing in the request can change it.
 */

const AHEAD_DAYS = 90;
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const text = (example) => ({ type: "string", __example__: example });
const options = (...titles) => ({
  type: "array",
  items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } },
  __example__: titles.map((title) => ({ id: title, title })),
});
const ask = (label, payload) => ({
  type: "Footer",
  label,
  "on-click-action": { name: "data_exchange", payload },
});

// No free-text box: people would write about their health in it.
export const LIVE_BOOKING_JSON = {
  version: "6.0",
  data_api_version: "3.0",
  routing_model: { DAY: ["TIME"], TIME: [] },
  screens: [
    {
      id: "DAY",
      title: "Book",
      data: { services: options("Consultation"), from: text("2027-01-04"), until: text("2027-04-04") },
      layout: {
        type: "SingleColumnLayout",
        children: [
          { type: "TextHeading", text: "What would you like to book?" },
          { type: "Dropdown", name: "service", label: "Service", required: true, "data-source": "${data.services}" },
          { type: "DatePicker", name: "date", label: "Day", required: true, "min-date": "${data.from}", "max-date": "${data.until}" },
          { type: "TextInput", name: "guests", label: "How many people?", "input-type": "number", required: true },
          ask("See free times", { service: "${form.service}", date: "${form.date}", guests: "${form.guests}" }),
        ],
      },
    },
    {
      id: "TIME",
      title: "Choose a time",
      terminal: true,
      success: true,
      data: { times: options("10:00"), summary: text("Consultation, Monday"), service: text("consultation"), date: text("2027-01-04"), guests: text("1") },
      layout: {
        type: "SingleColumnLayout",
        children: [
          { type: "TextBody", text: "${data.summary}" },
          { type: "Dropdown", name: "time", label: "Time", required: true, "data-source": "${data.times}" },
          { type: "TextInput", name: "name", label: "Your name", required: true },
          ask("Book", {
            service: "${data.service}",
            date: "${data.date}",
            guests: "${data.guests}",
            time: "${form.time}",
            name: "${form.name}",
          }),
        ],
      },
    },
  ],
};

/** Older versions of WhatsApp send a day as a timestamp. */
const asDay = (date) => (/^\d{12,13}$/.test(date ?? "") ? new Date(Number(date)).toISOString().slice(0, 10) : date);

async function load(organizationId) {
  const organization = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  const settings = bookingSettings(organization);
  // Stays are booked by the night, which this form does not ask.
  return { settings, services: settings.enabled ? settings.services.filter(({ kind }) => kind === "slot") : [], organization };
}

export async function assertBookable({ organizationId }) {
  const { services } = await load(organizationId);
  if (!services.length) {
    throw new ValidationError("Switch bookings on and add a service with set times first. Overnight stays are not in this form yet.");
  }
}

function dayScreen({ services, zone }, error) {
  const today = localDate(zone, new Date());
  return {
    screen: "DAY",
    data: {
      services: services.map(({ key, name }) => ({ id: key, title: name.slice(0, 30) })),
      from: today,
      until: addDays(today, AHEAD_DAYS),
      ...(error ? { error_message: error } : {}),
    },
  };
}

async function timeScreen({ organizationId, services, data }, error) {
  const service = services.find(({ key }) => key === data.service);
  if (!service) throw new ValidationError("Choose a service");
  const guests = String(data.guests ?? "1");
  const { results } = await checkAvailability({ organizationId, args: { service: service.key, date: data.date, guests } });
  const free = results[0].times.filter(({ available }) => available);
  if (!free.length) throw new ValidationError(`Nothing is free on ${results[0].day}. Choose another day.`);
  return {
    screen: "TIME",
    data: {
      times: free.map(({ time }) => ({ id: time, title: time })),
      summary: `${service.name}, ${results[0].day}`,
      service: service.key,
      date: String(data.date),
      guests,
      ...(error ? { error_message: error } : {}),
    },
  };
}

/** The next screen, or null when this business takes no bookings now. */
export async function liveBookingScreen({ submission, action, screen, data: sent = {} }) {
  const data = { ...sent, date: asDay(sent.date) };
  const { organizationId, contactId, conversationId, token } = submission;
  const { services, organization } = await load(organizationId);
  if (!services.length) return null;
  const context = { organizationId, services, zone: organizationTimezone(organization), data };
  if (action !== "data_exchange") return dayScreen(context);

  if (screen === "DAY") {
    try {
      return await timeScreen(context);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      return dayScreen(context, error.message);
    }
  }

  try {
    const { service, date, guests, time, name } = data;
    if (!services.some(({ key }) => key === service)) throw new ValidationError("Choose a service");
    const { booking } = await createBooking({
      organizationId,
      contactId,
      conversationId,
      args: { service, date, guests, time, name },
      // WhatsApp asks again when an answer is slow.
      idempotencyKey: `form:${submission.id}`,
      actor: "contact",
    });
    const { reference, status, service: booked, when, guests: people } = describeBooking(booking, context.zone);
    return {
      screen: "SUCCESS",
      data: {
        extension_message_response: {
          params: { flow_token: token, booking_reference: reference, status, service: booked, when, guests: people, name },
        },
      },
    };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    // Someone else took it. Show what is left; with nothing left the customer goes back.
    return timeScreen(context, error.message).catch((none) => {
      if (!(none instanceof AppError)) throw none;
      return {
        screen: "TIME",
        data: { times: [{ id: "none", title: "No times left" }], summary: none.message, service: "", date: "", guests: "", error_message: "Go back and choose another day." },
      };
    });
  }
}
