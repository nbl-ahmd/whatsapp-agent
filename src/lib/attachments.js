/**
 * Files a teammate picks to send on WhatsApp. The server checks every file
 * again; this only names the type, shrinks photos and answers at once.
 */

const MB = 1024 * 1024;
const PHOTO_MAX = 5 * MB;
const DOCUMENT_MAX = 100 * MB;
// Tried in turn. The first is sharper than WhatsApp's own photos.
const PHOTO_EDGES = [2560, 1600];

const PHOTOS = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const OPEN_XML = "application/vnd.openxmlformats-officedocument";
const DOCUMENTS = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: `${OPEN_XML}.wordprocessingml.document`,
  xls: "application/vnd.ms-excel",
  xlsx: `${OPEN_XML}.spreadsheetml.sheet`,
  ppt: "application/vnd.ms-powerpoint",
  pptx: `${OPEN_XML}.presentationml.presentation`,
  txt: "text/plain",
};

/** Naming JPEG, not every image, is what makes an iPhone hand over a JPEG instead of HEIC. */
export const ACCEPTED_FILES = [
  ...new Set([...Object.values(PHOTOS), ...Object.values(DOCUMENTS)]),
  ...Object.keys(DOCUMENTS).map((extension) => `.${extension}`),
].join(",");

/** Redraw a photo as a JPEG WhatsApp takes. Phone cameras often go past its 5 MB. */
async function asSmallJpeg(file) {
  let picture;
  try {
    picture = await createImageBitmap(file);
  } catch {
    throw new Error("This photo cannot be opened here. Save it as JPEG or PNG and try again.");
  }
  try {
    for (const edge of PHOTO_EDGES) {
      const scale = Math.min(1, edge / Math.max(picture.width, picture.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff"; // JPEG has no see-through parts
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
      if (blob && blob.size <= PHOTO_MAX) return blob;
    }
  } finally {
    picture.close();
  }
  throw new Error("This photo is too large. WhatsApp takes photos up to 5 MB.");
}

/**
 * Get a picked file ready to send. Throws an Error with words for the person.
 *
 * @param {File} file
 * @returns {Promise<{ type: "image"|"document", file: Blob, filename: string }>}
 */
export async function prepareAttachment(file) {
  if (!file.size) throw new Error("This file is empty.");
  const extension = file.name.includes(".") ? file.name.split(".").pop().toLowerCase() : "";

  if (file.type.startsWith("image/") || PHOTOS[extension]) {
    const mime = file.type || PHOTOS[extension];
    const fits = file.size <= PHOTO_MAX && ["image/jpeg", "image/png"].includes(mime);
    return {
      type: "image",
      file: fits ? file.slice(0, file.size, mime) : await asSmallJpeg(file),
      filename: file.name,
    };
  }

  // Windows and Android often leave a document's type empty or wrong.
  const mime = DOCUMENTS[extension] ?? (Object.values(DOCUMENTS).includes(file.type) ? file.type : null);
  if (!mime) {
    throw new Error("WhatsApp cannot send this kind of file. Use a photo, or a PDF, Word, Excel, PowerPoint or text file.");
  }
  if (file.size > DOCUMENT_MAX) throw new Error("This file is too large. WhatsApp takes documents up to 100 MB.");
  return { type: "document", file: file.slice(0, file.size, mime), filename: file.name };
}
