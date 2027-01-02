/**
 * Meta's user ids: a country code, a full stop and letters or digits, such as
 * US.13491208655302741918. They belong to one business portfolio. The parent ids
 * some large businesses get (US.ENT.…) are not stored, so they do not match.
 */
export const isWhatsAppUserId = (value) => /^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(String(value ?? ""));

/** Meta takes a phone number in `to` and a user id in `recipient`. */
export const recipientFields = (to) => (isWhatsAppUserId(to) ? { recipient: to } : { to });
