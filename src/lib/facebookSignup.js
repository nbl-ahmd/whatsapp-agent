/**
 * Meta's sign-up window. The window tells the page which number was chosen in a
 * message, and hands over a one-time code in the login callback. The code is the
 * proof; the ids only help the server choose.
 */

let loading = null;

/** Load Meta's script once. Call it before the click, or browsers block the window. */
export function loadMeta({ appId, graphApiVersion }) {
  loading ??= new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: false, xfbml: false, version: graphApiVersion });
      resolve();
    };
    const script = document.createElement("script");
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("Meta's window could not load. Switch off any ad blocker for this page, then reload it."));
    };
    document.body.append(script);
  });
  return loading;
}

/** Only Meta itself. Checking the ending alone would also accept evilfacebook.com. */
export function isFromMeta(origin) {
  if (!URL.canParse(origin)) return false;
  const { protocol, hostname } = new URL(origin);
  return protocol === "https:" && (hostname === "facebook.com" || hostname.endsWith(".facebook.com"));
}

/** The sign-up news inside a window message, or null for anything else. */
export function readSignupMessage({ origin, data }) {
  if (!isFromMeta(origin)) return null;
  let message = data;
  if (typeof data === "string") {
    try {
      message = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (message?.type !== "WA_EMBEDDED_SIGNUP") return null;
  const details = message.data ?? {};
  return {
    event: message.event,
    phoneNumberId: details.phone_number_id ?? null,
    // Version 5 sends a list; earlier versions sent one id.
    wabaId: details.messaging_account_ids?.length === 1 ? details.messaging_account_ids[0] : (details.waba_id ?? null),
    error: details.error_message ?? null,
  };
}

/**
 * Open the window. Resolves with what to send to our server, or null when the
 * person closed it. Must run directly in a click.
 */
export function openSignup({ configId, coexistence }) {
  return new Promise((resolve, reject) => {
    let chosen = {};
    const listen = (event) => {
      const news = readSignupMessage(event);
      if (!news) return;
      if (news.event === "ERROR") chosen = { error: news.error };
      else if (String(news.event).startsWith("FINISH")) chosen = { phoneNumberId: news.phoneNumberId, wabaId: news.wabaId };
    };
    window.addEventListener("message", listen);
    window.FB.login(
      (response) => {
        // The message and this callback race each other; the ids may be a moment behind.
        setTimeout(() => {
          window.removeEventListener("message", listen);
          const code = response?.authResponse?.code;
          if (code) resolve({ code, phoneNumberId: chosen.phoneNumberId ?? undefined, wabaId: chosen.wabaId ?? undefined });
          else if (chosen.error) reject(new Error(`Meta could not finish: ${chosen.error}`));
          else if (chosen.phoneNumberId) {
            reject(new Error('Almost done, but the last window was closed early. Open it again and press "Finish".'));
          } else resolve(null);
        }, 800);
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: {
          version: "v5",
          // On by default at Meta, so switching it off has to be said.
          ...(coexistence ? {} : { features: [{ name: "whatsapp_business_app_onboarding", enabled: false }] }),
        },
      },
    );
  });
}
