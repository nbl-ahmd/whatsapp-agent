/** Amounts travel as whole paise or cents, so nothing is lost to rounding. */

const digits = (currency) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;

export function formatMoney(amount, currency) {
  if (amount === null || amount === undefined) return "Not set";
  const value = amount / 10 ** digits(currency);
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(value) ? 0 : digits(currency),
  }).format(value);
}

/** What someone typed, as paise or cents. Blank is null. */
export function toMinor(text, currency) {
  const clean = String(text ?? "").replace(/[,\s]/g, "");
  return clean === "" ? null : Math.round(Number(clean) * 10 ** digits(currency));
}

export const fromMinor = (amount, currency) =>
  amount === null || amount === undefined ? "" : String(amount / 10 ** digits(currency));

/** Our AI cost: millionths of a dollar, or null when the price is not known. */
export function formatCost(cost) {
  if (cost === null || cost === undefined) return "Unknown";
  if (cost > 0 && cost < 10_000) return "< $0.01";
  return new Intl.NumberFormat("en", { style: "currency", currency: "USD" }).format(cost / 1_000_000);
}
