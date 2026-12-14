import { prisma } from "../../db/prisma.js";
import { decryptSecret } from "../../lib/crypto.js";
import { NotFoundError } from "../../lib/errors.js";
import { getInsight, getProfile, listMedia } from "./api.js";

/** One account's numbers: Meta's figures plus what this desk did with it. */

const DAYS = 7;

async function deskActivity(organizationId, instagramAccountId, since) {
  const where = { organizationId, instagramAccountId, createdAt: { gte: since } };
  const sent = { ...where, direction: "outbound", status: { not: "failed" } };
  const [received, replies, commentReplies, newConversations] = await Promise.all([
    prisma.message.count({ where: { ...where, direction: "inbound" } }),
    prisma.message.count({ where: sent }),
    prisma.message.count({ where: { ...sent, idempotencyKey: { startsWith: "comment:" } } }),
    prisma.conversation.count({ where }),
  ]);
  return { received, replies, commentReplies, newConversations };
}

// Asked one by one: Meta refuses the whole request if it dislikes any metric.
const METRICS = ["reach", "views", "accounts_engaged"];

async function insightTotals(api, range, errors) {
  const rows = await Promise.all(
    METRICS.map((metric) => attempt(getInsight({ ...api, ...range, metric }), errors)),
  );
  const found = rows.flatMap((result) => result?.data ?? []);
  return found.length
    ? Object.fromEntries(found.map((row) => [row.name, row.total_value?.value ?? null]))
    : null;
}

/** Each of Meta's calls may fail on its own; the rest of the report stays. */
async function attempt(task, errors) {
  try {
    return await task;
  } catch (error) {
    errors.push(error.message);
    return null;
  }
}

export async function getReport({ organizationId, accountId }) {
  const account = await prisma.instagramAccount.findFirst({
    where: { id: String(accountId ?? ""), organizationId, status: "connected" },
  });
  if (!account) throw new NotFoundError("Connected Instagram account not found");

  const api = { igUserId: account.igUserId, accessToken: decryptSecret(account.accessToken) };
  const now = new Date();
  const since = new Date(now.getTime() - DAYS * 24 * 60 * 60_000);
  const errors = [];
  const [profile, media, insights, activity] = await Promise.all([
    attempt(getProfile(api), errors),
    attempt(listMedia(api), errors),
    insightTotals(
      api,
      { since: Math.floor(since.getTime() / 1000), until: Math.floor(now.getTime() / 1000) },
      errors,
    ),
    deskActivity(organizationId, account.id, since),
  ]);

  return {
    days: DAYS,
    followers: profile?.followers_count ?? null,
    posts: profile?.media_count ?? null,
    insights,
    media: (media?.data ?? []).map((item) => ({
      id: item.id,
      caption: item.caption ?? "",
      type: item.media_type,
      url: item.permalink,
      at: item.timestamp,
      likes: item.like_count ?? null,
      comments: item.comments_count ?? null,
    })),
    activity,
    errors: [...new Set(errors)],
  };
}
