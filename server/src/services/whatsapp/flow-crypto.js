import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  generateKeyPair,
  privateDecrypt,
} from "node:crypto";
import { promisify } from "node:util";

/**
 * Meta's envelope for forms that ask our server for data. Each request brings its own
 * AES key, locked with our public key; the answer uses that key with the IV inverted.
 */

const TAG_LENGTH = 16;

export async function newKeyPair() {
  const { privateKey } = await promisify(generateKeyPair)("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return privateKey;
}

export const publicKeyOf = (privateKey) => createPublicKey(privateKey).export({ type: "spki", format: "pem" });

/** Throws when the request was not locked for this key. */
export function openRequest(body, privateKey) {
  const bytes = (name) => Buffer.from(String(body?.[name] ?? ""), "base64");
  const key = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    bytes("encrypted_aes_key"),
  );
  if (key.length !== 16) throw new Error("Unexpected key length");
  const iv = bytes("initial_vector");
  const sealed = bytes("encrypted_flow_data");
  const decipher = createDecipheriv("aes-128-gcm", key, iv, { authTagLength: TAG_LENGTH });
  decipher.setAuthTag(sealed.subarray(-TAG_LENGTH));
  const text = Buffer.concat([decipher.update(sealed.subarray(0, -TAG_LENGTH)), decipher.final()]);
  return { request: JSON.parse(text.toString("utf8")), key, iv };
}

export function sealAnswer(answer, { key, iv }) {
  const cipher = createCipheriv("aes-128-gcm", key, Buffer.from(iv.map((byte) => byte ^ 0xff)), {
    authTagLength: TAG_LENGTH,
  });
  return Buffer.concat([cipher.update(JSON.stringify(answer), "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}
