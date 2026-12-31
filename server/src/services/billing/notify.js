import { env } from "../../config/env.js";
import { prisma } from "../../db/prisma.js";
import { logger } from "../../lib/logger.js";
import { sendEmail } from "../email/index.js";

/** Email the people who run the service that a payment waits. Never throws: Admin shows it too. */
export async function tellOperators({ request, business }) {
  try {
    const operators = await prisma.user.findMany({ where: { isOperator: true, isActive: true }, select: { email: true } });
    const name = String(business ?? "A business").replace(/\s+/g, " ").slice(0, 100);
    const digits = new Intl.NumberFormat("en", { style: "currency", currency: request.currency }).resolvedOptions().maximumFractionDigits;
    const amount = `${request.currency} ${(request.amount / 10 ** digits).toLocaleString("en-IN")}`;
    const what = request.kind === "plan" ? `the ${request.plan} plan, ${request.months} month(s)` : `${request.credits} AI credits`;
    const text = [
      `${name} says they paid ${amount} for ${what}.`,
      `Reference: ${request.reference ?? "none"}`,
      "",
      "Check that the money arrived, then approve or reject it:",
      `${env.frontendUrl.split(",")[0].trim().replace(/\/$/, "")}/admin/payments`,
    ].join("\n");
    const results = await Promise.allSettled(operators.map(({ email }) => sendEmail({ to: email, subject: `Payment to check: ${name}, ${amount}`, text })));
    for (const { reason } of results) if (reason) logger.warn("Could not email about a payment", { error: reason.message });
  } catch (error) {
    logger.warn("Could not email about a payment", { error: error?.message });
  }
}
