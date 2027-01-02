import { prisma } from "../../db/prisma.js";
import { ForbiddenError } from "../../lib/errors.js";
import { messagesLeft } from "../plans/index.js";

/**
 * Checks before something large goes out. A limit reached halfway would leave part
 * of an audience without the message, and nobody could tell which part.
 */

/** Messages left this month, less what campaigns already on their way will use. */
export async function messagesFree(organizationId) {
  const left = await messagesLeft(organizationId);
  if (left === null) return null;
  const promised = await prisma.campaignRecipient.count({
    where: { status: "pending", campaign: { organizationId, status: "sending" } },
  });
  return Math.max(0, left - promised);
}

export async function assertEnoughMessages(organizationId, people) {
  const free = await messagesFree(organizationId);
  if (free !== null && people > free) {
    throw new ForbiddenError(
      `This goes to ${people} people, but your plan has ${free} messages left this month. Choose a smaller group, or upgrade.`,
    );
  }
}
