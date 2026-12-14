import { prisma } from "../../db/prisma.js";
import { QUEUE_TOPIC } from "../../lib/constants.js";
import { decryptSecret } from "../../lib/crypto.js";
import { ConflictError, NotFoundError, ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { asString } from "../../lib/validate.js";
import { recordAudit } from "../../lib/audit.js";
import { createContainer, getContainer, publishContainer } from "./api.js";

/**
 * Scheduled Instagram posts. A post is public and cannot be taken back through
 * the API, so each one is published at most once: a failure is reported, never
 * retried automatically.
 */

export const MEDIA_TYPES = ["image", "reel"];
const POLL_MS = 30_000;
// Meta says to give a video about five minutes.
const MAX_POLLS = 10;
const STALE_MS = 30 * 60_000;

function parsePublishAt(value) {
  if (!value) return new Date();
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw new ValidationError("publishAt is not a valid date");
  return at;
}

function parseUrl(value) {
  const url = asString(value, "mediaUrl", { required: true, max: 2000 });
  if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
    throw new ValidationError("The media link must be a public https:// address");
  }
  return url;
}

function enqueue(post, { attempt = 0, runAt = post.publishAt } = {}) {
  return queue.enqueue(
    QUEUE_TOPIC.INSTAGRAM_PUBLISH,
    { organizationId: post.organizationId, postId: post.id, attempt },
    { dedupeKey: `instagram.publish:${post.id}:${attempt}`, runAt },
  );
}

export async function schedulePost({ organizationId, userId, data, req = null }) {
  const account = await prisma.instagramAccount.findFirst({
    where: { id: String(data.accountId ?? ""), organizationId, status: "connected" },
  });
  if (!account) throw new ValidationError("Choose a connected Instagram account");
  const mediaType = data.mediaType ?? "image";
  if (!MEDIA_TYPES.includes(mediaType)) {
    throw new ValidationError(`mediaType must be one of: ${MEDIA_TYPES.join(", ")}`);
  }

  const post = await prisma.instagramPost.create({
    data: {
      organizationId,
      instagramAccountId: account.id,
      mediaType,
      mediaUrl: parseUrl(data.mediaUrl),
      caption: asString(data.caption, "caption", { max: 2200 }) || null,
      publishAt: parsePublishAt(data.publishAt),
    },
  });
  await recordAudit({
    organizationId,
    userId,
    action: "instagram.post.scheduled",
    entityType: "InstagramPost",
    entityId: post.id,
    req,
  });
  await enqueue(post);
  return post;
}

export function listPosts({ organizationId }) {
  return prisma.instagramPost.findMany({
    where: { organizationId },
    orderBy: { publishAt: "desc" },
    include: { instagramAccount: { select: { username: true } } },
    take: 50,
  });
}

export async function cancelPost({ organizationId, postId }) {
  const post = await prisma.instagramPost.findFirst({ where: { id: postId, organizationId } });
  if (!post) throw new NotFoundError("Post not found");
  const { count } = await prisma.instagramPost.updateMany({
    where: { id: post.id, status: "scheduled" },
    data: { status: "cancelled" },
  });
  if (!count) throw new ConflictError("This post can no longer be cancelled");
}

/** Queue handler. Never throws once Meta has been asked, so nothing posts twice. */
export async function publishPost({ organizationId, postId, attempt = 0 }) {
  if (attempt === 0) {
    // Claim it, so a cancel or a second delivery cannot slip in.
    const { count } = await prisma.instagramPost.updateMany({
      where: { id: postId, organizationId, status: "scheduled" },
      data: { status: "publishing" },
    });
    if (!count) return;
  }
  const post = await prisma.instagramPost.findFirst({
    where: { id: postId, organizationId, status: "publishing" },
    include: { instagramAccount: true },
  });
  if (!post) return;
  const update = (data) => prisma.instagramPost.update({ where: { id: post.id }, data });

  try {
    const account = post.instagramAccount;
    if (account.status !== "connected") throw new Error("The Instagram account is disconnected");
    const api = { igUserId: account.igUserId, accessToken: decryptSecret(account.accessToken) };

    let { containerId } = post;
    if (!containerId) {
      const container = await createContainer({
        ...api,
        mediaType: post.mediaType,
        url: post.mediaUrl,
        caption: post.caption,
      });
      containerId = container.id;
      await update({ containerId });
    }

    const { status_code: state, status } = await getContainer({ ...api, containerId });
    if (state === "IN_PROGRESS") {
      if (attempt >= MAX_POLLS) throw new Error("Instagram was still processing the media");
      await enqueue(post, { attempt: attempt + 1, runAt: new Date(Date.now() + POLL_MS) });
      return;
    }
    // A repeated job can find the post already out. Calling that a failure would
    // invite someone to post it a second time.
    if (state === "PUBLISHED") {
      await update({ status: "published", error: null });
      return;
    }
    if (state !== "FINISHED") throw new Error(status || `Instagram rejected the media (${state})`);

    // No answer, or a failed write afterwards, does not mean it was not posted.
    const published = await publishContainer({ ...api, containerId }).catch((error) => {
      throw new Error(`Check Instagram before posting again. ${error.message}`);
    });
    await update({ status: "published", igMediaId: published.id, error: null });
  } catch (error) {
    logger.warn("Instagram post failed", { postId: post.id, error: error.message });
    await update({ status: "failed", error: String(error.message).slice(0, 500) });
  }
}

/** After a restart: re-queue what is waiting, and give up on what was cut off. */
export async function resumePosts() {
  await prisma.instagramPost.updateMany({
    where: { status: "publishing", updatedAt: { lt: new Date(Date.now() - STALE_MS) } },
    data: { status: "failed", error: "Interrupted. Check Instagram before posting it again." },
  });
  const waiting = await prisma.instagramPost.findMany({ where: { status: "scheduled" } });
  for (const post of waiting) await enqueue(post);
}
