import { createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CHANNEL } from "../../lib/constants.js";
import { decryptSecret, encryptSecret, isEncrypted } from "../../lib/crypto.js";
import { ExternalServiceError, ValidationError } from "../../lib/errors.js";
import { getConversationDetail } from "../conversations/service.js";
import { isBlockedNumber } from "../whatsapp/blocked.js";
import { uploadFile } from "./outbound.js";

/**
 * A photo or document a teammate picked on their device. It goes straight to
 * Meta and is never kept here. The browser gets back a sealed ticket instead of
 * Meta's id, so a file can only be sent in the chat it was uploaded for.
 */

const MB = 1024 * 1024;
const TICKET_HOURS = 24;
// A large document on a slow line to Meta needs longer than an ordinary call.
const UPLOAD_TIMEOUT_MS = 120_000;

const startsWith = (...bytes) => (head) => head.subarray(0, bytes.length).equals(Buffer.from(bytes));
const isZip = startsWith(0x50, 0x4b, 0x03, 0x04);
const isOldOffice = startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
const OPEN_XML = "application/vnd.openxmlformats-officedocument";

// https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media
const image = { kind: "image", maxBytes: 5 * MB };
const document = { kind: "document", maxBytes: 100 * MB };
const FILE_TYPES = {
  "image/jpeg": { ...image, extension: "jpg", looksRight: startsWith(0xff, 0xd8, 0xff) },
  "image/png": { ...image, extension: "png", looksRight: startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  // The PDF mark may follow a few stray bytes.
  "application/pdf": { ...document, extension: "pdf", looksRight: (head) => head.includes("%PDF-") },
  "text/plain": { ...document, extension: "txt", looksRight: (head) => !head.includes(0) },
  "application/msword": { ...document, extension: "doc", looksRight: isOldOffice },
  "application/vnd.ms-excel": { ...document, extension: "xls", looksRight: isOldOffice },
  "application/vnd.ms-powerpoint": { ...document, extension: "ppt", looksRight: isOldOffice },
  [`${OPEN_XML}.wordprocessingml.document`]: { ...document, extension: "docx", looksRight: isZip },
  [`${OPEN_XML}.spreadsheetml.sheet`]: { ...document, extension: "xlsx", looksRight: isZip },
  [`${OPEN_XML}.presentationml.presentation`]: { ...document, extension: "pptx", looksRight: isZip },
};

function tooLarge({ kind, maxBytes }) {
  const name = kind === "image" ? "photos" : "documents";
  return new ValidationError(`This file is too large. WhatsApp takes ${name} up to ${maxBytes / MB} MB.`);
}

/** Write the upload to disk, so a large file never sits in memory. */
async function saveTo(file, body, fileType) {
  let size = 0;
  async function* counted() {
    for await (const chunk of body.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > fileType.maxBytes) throw tooLarge(fileType);
      yield chunk;
    }
  }
  await pipeline(Readable.from(counted(), { objectMode: false }), createWriteStream(file));
  if (!size) throw new ValidationError("This file is empty");
}

async function firstBytes(file) {
  const handle = await open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(1024), 0, 1024, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Check a file and store it with Meta. Nothing reaches the customer yet.
 *
 * @param {{ organizationId: string, conversationId: string, contentType?: string, contentLength?: number, body: Readable }} params
 * @returns {Promise<{ upload: string, type: "image"|"document" }>}
 */
export async function uploadAttachment({ organizationId, conversationId, contentType, contentLength, body }) {
  const conversation = await getConversationDetail({ organizationId, conversationId });
  if (conversation.channel === CHANNEL.INSTAGRAM) {
    throw new ValidationError("Only text can be sent on Instagram for now");
  }
  if (!conversation.phoneNumberId) {
    throw new ValidationError("This chat's WhatsApp number was disconnected. You can read it, but not reply here.");
  }
  if (isBlockedNumber(conversation.phoneNumber)) throw new ValidationError("This number is blocked on this server");

  const mime = String(contentType ?? "").split(";")[0].trim().toLowerCase();
  const fileType = Object.hasOwn(FILE_TYPES, mime) ? FILE_TYPES[mime] : null;
  if (!fileType) {
    throw new ValidationError(
      "WhatsApp cannot send this kind of file. Use a JPEG or PNG photo, or a PDF, Word, Excel, PowerPoint or text file.",
    );
  }
  if (contentLength > fileType.maxBytes) throw tooLarge(fileType);

  const folder = await mkdtemp(path.join(tmpdir(), "attachment-"));
  try {
    const file = path.join(folder, "file");
    await saveTo(file, body, fileType);
    if (!fileType.looksRight(await firstBytes(file))) {
      throw new ValidationError("This file is damaged, or is not the kind of file its name says.");
    }

    let mediaId;
    try {
      mediaId = await uploadFile({
        organizationId,
        phoneNumberId: conversation.phoneNumberId,
        data: await openAsBlob(file, { type: mime }),
        type: mime,
        filename: `file.${fileType.extension}`,
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
    } catch (error) {
      // No answer from Meta. Unlike a message, a repeated upload does no harm.
      if (error?.details?.reason) {
        throw new ExternalServiceError("The file did not reach WhatsApp, so nothing was sent. Try again.");
      }
      throw error;
    }
    if (!mediaId) throw new ExternalServiceError("WhatsApp did not accept the file, so nothing was sent. Try again.");

    const ticket = {
      kind: "attachment",
      organizationId,
      conversationId,
      mediaId,
      type: fileType.kind,
      expiresAt: Date.now() + TICKET_HOURS * 60 * 60_000,
    };
    return { upload: encryptSecret(JSON.stringify(ticket)), type: fileType.kind };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Read a ticket back. Only one we sealed, for this chat, is accepted. */
export function openTicket({ organizationId, conversationId, upload }) {
  let ticket = null;
  try {
    // Text that was never sealed would come back from decryptSecret unchanged.
    if (isEncrypted(upload)) ticket = JSON.parse(decryptSecret(upload));
  } catch {
    // Altered, or sealed with another key: refused below.
  }
  if (
    ticket?.kind !== "attachment" ||
    ticket.organizationId !== organizationId ||
    ticket.conversationId !== conversationId ||
    !(ticket.expiresAt > Date.now())
  ) {
    throw new ValidationError("This attachment can no longer be sent. Choose the file again.");
  }
  return { id: ticket.mediaId, type: ticket.type };
}
