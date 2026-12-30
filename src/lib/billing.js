/** The last day of `months` more, after the paid period ends, or after today. As YYYY-MM-DD. */
export function addMonths(paidUntil, months = 1) {
  const from = paidUntil && new Date(paidUntil) > new Date() ? new Date(paidUntil) : new Date();
  const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return next.toISOString().slice(0, 10);
}

/** Whole credits that an amount buys. The server works this out again. */
export const creditsFor = (amount, creditPrice) => (creditPrice && amount > 0 ? Math.floor(amount / creditPrice) : 0);

/**
 * The end date to suggest for a plan payment. Empty when they move to another plan
 * with time left: that time was paid at another price, so a person must decide.
 */
export function suggestUntil({ plan, currentPlan, paidUntil, months = 1 }) {
  const timeLeft = paidUntil && new Date(paidUntil) > new Date();
  return timeLeft && plan !== currentPlan ? "" : addMonths(paidUntil, months);
}
