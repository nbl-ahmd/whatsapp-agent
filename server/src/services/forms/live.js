import { prisma } from "../../db/prisma.js";
import { logger } from "../../lib/logger.js";
import { liveBookingScreen } from "./live-booking.js";

export const LIVE_BOOKING = "live_booking";
export const LIVE_BOOKING_ANSWERS = ["name", "service", "when", "guests", "booking_reference"];

const closed = { status: 427, answer: { error_msg: "This form is no longer open. Write to us and we will send a new one." } };

/** What a form shows next. The token decides the customer; the request cannot. */
export async function nextFormScreen({ organizationId, request }) {
  const { action, screen, data, flow_token: token } = request ?? {};
  if (action === "ping") return { status: 200, answer: { data: { status: "active" } } };
  if (data?.error) {
    logger.warn("WhatsApp could not show a form", { organizationId, error: String(data.error).slice(0, 200) });
    return { status: 200, answer: { data: { acknowledged: true } } };
  }

  const submission = token
    ? await prisma.flowSubmission.findFirst({ where: { token: String(token), organizationId, completedAt: null } })
    : null;
  if (!submission) return closed;
  // A form sent in a template does not say which one it is, and there is only one of this kind.
  if (submission.metaFlowId) {
    const live = await prisma.whatsAppFlow.count({
      where: { organizationId, metaFlowId: submission.metaFlowId, kind: LIVE_BOOKING },
    });
    if (!live) return closed;
  }
  const answer = await liveBookingScreen({ submission, action, screen, data: data ?? {} });
  return answer ? { status: 200, answer } : closed;
}
