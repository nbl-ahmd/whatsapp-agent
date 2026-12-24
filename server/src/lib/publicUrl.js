import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { env } from "../config/env.js";
import { ValidationError } from "./errors.js";

/**
 * Guard for addresses a tenant typed in and this server will call. Without it,
 * anyone with an account could use the server to reach its private network.
 * Development machines may use local addresses (a local model, a test receiver).
 */

// Kept apart: Node would match every IPv4 address against the "mapped" IPv6 range.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
]) {
  blocked4.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 127],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
]) {
  blocked6.addSubnet(address, prefix, "ipv6");
}

export function isPrivateAddress(address) {
  const family = isIP(address);
  if (family === 4) return blocked4.check(address, "ipv4");
  if (family === 6) return blocked6.check(address, "ipv6");
  return true;
}

export async function assertPublicUrl(value, field = "url") {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw new ValidationError(`${field} must be a valid absolute URL`);
  }
  if (!env.isProduction) return url;
  if (url.protocol !== "https:") throw new ValidationError(`${field} must start with https://`);

  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true }).catch(() => [])).map((entry) => entry.address);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new ValidationError(`${field} must be a public internet address`);
  }
  return url;
}
