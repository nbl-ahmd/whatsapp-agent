import { createECDH, hkdfSync } from "node:crypto";
import { sendNotification } from "web-push";
import { prisma } from "../../db/prisma.js";
import { CONVERSATION_MODE, CONVERSATION_STATUS, QUEUE_TOPIC } from "../../lib/constants.js";
import { ValidationError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";
import { queue } from "../../lib/queue.js";
import { asString } from "../../lib/validate.js";
import { customerName } from "../conversations/service.js";
import { appUrl } from "../email/index.js";

/**
 * Notifications on a phone or computer, also while the app is closed. The
 * browser gives us an address at Google, Apple, Mozilla or Microsoft; what we
 * post there is encrypted for that one device.
 */

/** Swapped in tests, so none of them reaches a real push service. */
export const transport = { send: sendNotification };

// The address comes from the browser and our server posts to it, so it may only
// ever be a real push service.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];
const MAX_DEVICES = 10;
const KEEP_FOR_SECONDS = 4 * 60 * 60;

let keys = null;

/**
 * The pair that proves a notification is from us. Worked out from the server's
 * own secret, so there is nothing more to set up. A new ENCRYPTION_KEY means
 * people switch notifications on again.
 */
function vapidKeys() {
  if (keys) return keys;
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) throw new Error("ENCRYPTION_KEY is not set");
  const pair = createECDH("prime256v1");
  pair.setPrivateKey(Buffer.from(hkdfSync("sha256", secret, "", "web-push-vapid-v1", 32)));
  // Node drops leading zeros, and the push services want all 32 bytes.
  const privateKey = Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()]).subarray(-32);
  keys = { publicKey: pair.getPublicKey("base64url"), privateKey: privateKey.toString("base64url") };
  return keys;
}

export const pushPublicKey = () => vapidKeys().publicKey;

function asEndpoint(value) {
  const endpoint = asString(value, "endpoint", { required: true, max: 1000 });
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  if (url?.protocol !== "https:" || url.port || url.username || !PUSH_HOSTS.some((host) => host.test(url.hostname))) {
    throw new ValidationError("This browser's notification service is not supported");
  }
  return url.href;
}

/** One row per device. Someone else signing in on it takes it over. */
export async function addDevice({ userId, subscription }) {
  const endpoint = asEndpoint(subscription?.endpoint);
  const p256dh = asString(subscription?.keys?.p256dh, "keys.p256dh", { required: true, max: 200 });
  const auth = asString(subscription?.keys?.auth, "keys.auth", { required: true, max: 100 });
  if (Buffer.from(p256dh, "base64url").length !== 65 || Buffer.from(auth, "base64url").length !== 16) {
    throw new ValidationError("The browser sent an incomplete notification key");
  }
  await prisma.pushDevice.upsert({
    where: { endpoint },
    create: { endpoint, userId, p256dh, auth },
    update: { userId, p256dh, auth },
  });
  const old = await prisma.pushDevice.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    skip: MAX_DEVICES,
    select: { id: true },
  });
  if (old.length) await prisma.pushDevice.deleteMany({ where: { id: { in: old.map(({ id }) => id) } } });
}

export async function removeDevice({ userId, endpoint }) {
  const { count } = await prisma.pushDevice.deleteMany({
    where: { userId, endpoint: asString(endpoint, "endpoint", { required: true, max: 1000 }) },
  });
  return count > 0;
}

/** Who is sending. The push services refuse a plain http address, as on a developer's machine. */
const sender = () => (appUrl().startsWith("https:") ? appUrl() : "mailto:developer@example.com");

async function deliver(devices, message) {
  const results = await Promise.all(
    devices.map(async (device) => {
      try {
        await transport.send(
          { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
          JSON.stringify(message),
          { vapidDetails: { subject: sender(), ...vapidKeys() }, TTL: KEEP_FOR_SECONDS, urgency: "high", timeout: 10_000 },
        );
        return true;
      } catch (error) {
        if ([404, 410].includes(error.statusCode)) {
          // Uninstalled, or notifications were switched off in the browser.
          await prisma.pushDevice.deleteMany({ where: { id: device.id } });
        } else {
          logger.warn("A notification could not be delivered", { status: error.statusCode, error: error.message });
        }
        return false;
      }
    }),
  );
  return results.filter(Boolean).length;
}

export async function sendTestNotification({ userId }) {
  const devices = await prisma.pushDevice.findMany({ where: { userId } });
  return deliver(devices, {
    title: "Notifications are on",
    body: "You will hear from us when a customer needs you.",
    url: "/inbox",
    tag: "test",
  });
}

/** Tell the team about a chat, in the background. Never throws: the chat matters more. */
export async function notifyAboutChat({ organizationId, conversationId, kind, key }) {
  try {
    await queue.enqueue(
      QUEUE_TOPIC.PUSH_SEND,
      { organizationId, conversationId, kind },
      { dedupeKey: `push:${kind}:${key}` },
    );
  } catch (error) {
    logger.warn("Could not queue a notification", { conversationId, error: error.message });
  }
}

/** Queue handler. The chat is read again, because someone may have dealt with it. */
export async function pushAboutChat({ organizationId, conversationId, kind }) {
  const chat = await prisma.conversation.findFirst({
    where: {
      id: conversationId,
      organizationId,
      mode: CONVERSATION_MODE.HUMAN,
      status: { not: CONVERSATION_STATUS.CLOSED },
    },
    include: { contact: true },
  });
  const reason = chat?.variables?.handoff?.reason;
  if (!chat || (kind === "handoff" && !reason)) return 0;

  const team = await prisma.pushDevice.findMany({ where: { user: { organizationId, isActive: true } } });
  // A new hand-over is for everyone: whoever had the chat before may be away. After
  // that it is theirs, and the others are only told if they cannot be.
  const owner = kind !== "handoff" ? team.filter((device) => device.userId === chat.assignedUserId) : [];
  const name = customerName(chat.contact);
  return deliver(owner.length ? owner : team, {
    title: kind === "handoff" ? `${name} needs you` : name,
    body: { handoff: reason, call: "Called, and nobody answered" }[kind] ?? "Sent a new message",
    url: `/inbox?chat=${chat.id}`,
    tag: chat.id,
  });
}
