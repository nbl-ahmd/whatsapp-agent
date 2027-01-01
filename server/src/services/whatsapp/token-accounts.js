import {
  getBusinesses,
  getBusinessWabas,
  getTokenApp,
  getWaba,
  getWabaPhoneNumbers,
  inspectToken,
} from "./service.js";

/** Which WhatsApp accounts can this access token open? */

const MANAGE = "whatsapp_business_management";
const SEND = "whatsapp_business_messaging";
const MAX_ACCOUNTS = 25;

const NOT_ASSIGNED =
  "Meta lists no WhatsApp account for this access token. Most often, the system user was not given one. " +
  "In Meta Business Settings, open System users, choose yours and press Assign assets. Add your messaging account, " +
  "and your WhatsApp account if it is listed too. Then make a new token and save it in step 1.";

const missing = (names) =>
  `This access token is missing a permission: ${names.join(" and ")}. Make a new token in Meta with it ticked, and save it in step 1.`;

/** Meta documents an app token for this; a token can often look itself up, which needs no app secret. */
async function inspect(token, appSecret, options) {
  try {
    return (await inspectToken(token, options))?.data ?? {};
  } catch (error) {
    // No answer at all, or a token Meta refuses: asking another way changes nothing.
    if (!error.details?.status || error.details.error?.code === 190 || !appSecret) throw error;
    const app = await getTokenApp(options);
    const appToken = `${app.id}|${appSecret}`;
    return (await inspectToken(token, { ...options, accessToken: appToken }))?.data ?? {};
  }
}

/** Every account of the businesses behind the token. Parts Meta refuses are left out. */
async function businessAccounts(options) {
  const ids = (result) => (result?.data ?? []).map((entry) => String(entry.id));
  const businesses = await getBusinesses(options).then(ids, () => []);
  const lists = await Promise.all(
    businesses.flatMap((id) =>
      ["owned", "client"].map((kind) => getBusinessWabas(id, kind, options).then(ids, () => [])),
    ),
  );
  return lists.flat();
}

/** Only accounts that really open are returned; the rest are ids Meta mentioned but refused. */
async function open(wabaId, options) {
  try {
    const [waba, numbers] = await Promise.all([getWaba(wabaId, options), getWabaPhoneNumbers(wabaId, options)]);
    return { id: waba?.id ?? wabaId, name: waba?.name ?? null, numbers: numbers?.data ?? [] };
  } catch (error) {
    if (!error.details?.status || error.details.status >= 500) throw error;
    return null;
  }
}

/**
 * @returns {Promise<{ accounts: { id: string, name: string|null, numbers: object[] }[], problem: string|null }>}
 *   `problem` says what to do, and can come with accounts.
 */
export async function findTokenAccounts({ token, appSecret = null, options }) {
  let info = null;
  try {
    info = await inspect(token, appSecret, options);
  } catch (error) {
    if (!error.details?.status || error.details.error?.code === 190) throw error;
    // Meta would not describe the token. Its businesses may still name the accounts.
  }

  if (info?.is_valid === false) {
    return { accounts: [], problem: "Meta no longer accepts this access token. Make a new one in Meta and save it in step 1." };
  }
  const scopes = info?.scopes ?? null;
  if (scopes && !scopes.includes(MANAGE)) {
    return { accounts: [], problem: missing([MANAGE, SEND].filter((name) => !scopes.includes(name))) };
  }

  let ids = (info?.granular_scopes ?? [])
    .filter((entry) => entry.scope === MANAGE)
    .flatMap((entry) => entry.target_ids ?? [])
    .map(String);
  if (ids.length === 0) ids = await businessAccounts(options);

  const opened = await Promise.all([...new Set(ids)].slice(0, MAX_ACCOUNTS).map((id) => open(id, options)));
  const accounts = opened.filter(Boolean);
  if (accounts.length === 0) return { accounts, problem: NOT_ASSIGNED };
  return { accounts, problem: scopes && !scopes.includes(SEND) ? missing([SEND]) : null };
}
