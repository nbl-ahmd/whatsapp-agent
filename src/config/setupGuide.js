/**
 * Where every key comes from, in plain steps. The setup guide and the pages the
 * keys are pasted into both show these, so there is one place to correct when
 * Meta, Google or OpenAI move a button. **Double stars** mark what to look for
 * on the other site.
 */

const META_APPS = { href: "https://developers.facebook.com/apps", label: "Open Meta for Developers" };
const META_BUSINESS = { href: "https://business.facebook.com/latest/settings", label: "Open Meta Business Settings" };
const WHATSAPP_MENU =
  "Open your app and choose **Use cases**, then **Customize** next to WhatsApp. In older apps, WhatsApp is in the menu on the left instead.";

/** Services that speak the OpenAI format. Choosing one fills in its address and model. */
export const AI_SERVICES = {
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.5-flash-lite",
    // Checked against Google's price page on 30 December 2026.
    models: [
      { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite" },
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
      { id: "gemini-helium", name: "Gemini Helium" },
      { id: "gemini-4-neon", name: "Gemini Neon", paid: true },
      { id: "gemini-4-carbon", name: "Gemini Carbon", paid: true },
    ],
    guide: "geminiKey",
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6-luna",
    // The bigger GPT-6 models refuse tools on the kind of request we make.
    models: [
      { id: "gpt-6-luna", name: "GPT-6 Luna", paid: true },
      { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", paid: true },
    ],
    guide: "openaiKey",
  },
  other: { label: "Another service", baseUrl: "", model: "" },
};

/** Which of these services an address belongs to. */
export const serviceOf = (baseUrl) => {
  const address = String(baseUrl ?? "").replace(/\/+$/, "");
  return Object.keys(AI_SERVICES).find((key) => AI_SERVICES[key].baseUrl === address) ?? "other";
};

/** Models that stop working, so the AI page can warn before customers notice. */
export const RETIRING_MODELS = {
  "gpt-4o-mini": { date: "14 January 2027", replacement: "gpt-6-luna" },
};

export const GUIDES = {
  clientPortfolio: {
    title: "How to open it",
    link: { href: "https://business.facebook.com", label: "Open Meta Business" },
    steps: [
      "Log in with your normal **Facebook** account.",
      "Create a **business portfolio**: enter your business name, your name and your email.",
      "Press **Create**, then confirm the email Meta sends you.",
    ],
    note: "Already have one for your Facebook page or adverts? Use that.",
  },
  clientInvite: {
    title: "How to invite us",
    link: META_BUSINESS,
    steps: [
      "Open **Settings**, then **People**.",
      "Press **Invite people** and enter the email we sent you.",
      "Choose **Full control**, so we can do the setup.",
      "Send the invitation.",
    ],
    note: "The account stays yours, and you can remove us at any time. Never send anyone your password, not even us.",
  },
  geminiKey: {
    title: "How to get a Google Gemini key",
    link: { href: "https://aistudio.google.com/apikey", label: "Open Google AI Studio" },
    steps: [
      "Sign in with a Google account and accept the terms.",
      "Press **Create API key**. A first-time account may already have one in the list.",
      "Copy the key and paste it here. The model is filled in for you.",
      "Before real customers write to you, press **Set up billing** next to your project in AI Studio.",
    ],
    note: "Without billing, Google allows only a limited number of requests, may use the chats to improve its products, and people may read them. With billing on, it does not use them that way.",
    problem: "New key refused? It can take a minute to start working. Wait, then test again.",
  },
  openaiKey: {
    title: "How to get an OpenAI key",
    link: { href: "https://platform.openai.com/api-keys", label: "Open OpenAI" },
    steps: [
      "Sign in and create a new key. The first one needs a phone number to verify.",
      "Copy the key straight away and paste it here.",
      "Open **Billing** and add credit. Without credit, the key is refused.",
    ],
    note: "This is billed separately from a ChatGPT subscription.",
  },
  metaApp: {
    title: "How to create your Meta app",
    link: META_APPS,
    steps: [
      "Log in with your Facebook account. The first time, Meta asks you to register as a developer. It is free.",
      "Press **Create app**, then enter a name and your email.",
      "Choose the use case **Connect with customers through WhatsApp**.",
      "Choose your business portfolio, or create one. This is where Meta keeps your business.",
      "Press **Next** until the app is created.",
    ],
    note: "Use a Facebook account you will keep. Whoever owns the app controls your number.",
  },
  appSecret: {
    title: "Where to find the app secret",
    link: META_APPS,
    steps: [
      "Open your app.",
      "In the menu on the left, choose **App settings**, then **Basic**.",
      "Next to **App secret**, press **Show**. Meta may ask for your Facebook password.",
      "Copy it and paste it here.",
    ],
    note: "It is 32 letters and numbers. The App ID above it is shorter and is not the secret.",
  },
  permanentToken: {
    title: "How to get an access token that keeps working",
    link: META_BUSINESS,
    steps: [
      "Under **Users**, open **System users** and press **Add**. Any name works, and the role **Employee** is enough.",
      "Select the new user and press **Assign assets**. Choose your app and switch on **Manage app**.",
      "In the same window, open **Messaging accounts**, choose yours and switch on full control.",
      "If **WhatsApp accounts** is in the list too, do the same there. Save.",
      "Press **Generate token** and choose your app.",
      "For the expiry, choose **Never** if Meta offers it.",
      "Tick **business_management**, **whatsapp_business_management** and **whatsapp_business_messaging**.",
      "Press **Generate token**, copy it, and paste it here. Meta does not show it again.",
    ],
    note: "If you chose 60 days, make a new token before then. Your number stops answering when it runs out.",
    problem: "Missing a permission or an account? Check that the app, the messaging account and the WhatsApp account were assigned to the system user.",
  },
  temporaryToken: {
    title: "Only testing? Use a temporary token",
    link: META_APPS,
    steps: [WHATSAPP_MENU, "Open **Step 1. Try it out** (older apps: **API Setup**) and press **Generate token**.", "Copy it and paste it here."],
    note: "It stops working within about a day, so replace it with a permanent one before customers write to you.",
  },
  accountId: {
    title: "Number not listed? Where to find the account ID",
    link: META_APPS,
    steps: [
      WHATSAPP_MENU,
      "For Meta's test number: open **Step 1. Try it out** and copy the **Messaging account ID**. Older apps call it the WhatsApp Business Account ID, under **API Setup**.",
      "For your own number: in Meta Business Settings, open **Accounts**, then **Messaging accounts**. Choose the account that has your number and copy its **ID**.",
    ],
    note: "The Phone number ID next to it looks similar, but it does not work here.",
    problem: "Nothing found? The access token must come from the same Meta app, and its system user needs access to this account.",
  },
  webhook: {
    title: "Where these go in Meta",
    link: META_APPS,
    steps: [
      WHATSAPP_MENU,
      "Open **Step 2. Production setup**, then **Configure Webhooks**. Older apps call this page **Configuration**.",
      "Paste the callback URL and the verify token from here, then press **Verify and save**.",
      "In the list of fields below, find **messages** and switch it on. Without this, Meta sends nothing.",
      "Come back here and press **Turn on incoming messages**.",
    ],
    note: "Every business with its own Meta app has to do this once. It is what brings your customers' messages here.",
    problem: "Meta refuses the address? Make a new verify token here and paste that one. The two must match exactly.",
  },
  publish: {
    title: "Publish your Meta app",
    link: META_APPS,
    steps: [
      "Open your app and choose **Publish** in the menu on the left. Older apps have an **App mode** switch at the top instead.",
      "If Meta says something is missing, fill it in under **App settings**, then **Basic**. This is usually an icon, a category, and web links to your privacy policy and to how people can have their data deleted.",
      "Press **Publish**.",
    ],
    note: "Until an app is published, Meta may hold back real messages, even though its test messages arrive. The links must describe your own business.",
  },
  realNumber: {
    title: "Use your own number instead of the test number",
    link: { href: "https://business.facebook.com/latest/whatsapp_manager", label: "Open WhatsApp Manager" },
    steps: [
      "Open **Account tools**, then **Phone numbers**, and add your number.",
      "Enter the name customers will see, then the code Meta sends by SMS or call.",
      "Add a payment method for your WhatsApp account in Meta Business Settings.",
      "Come back here, press **Find my numbers** and connect the new number.",
      "Not in the list? It is under a different WhatsApp account. Give your system user access to that account in Meta, then paste that account's ID here instead.",
      "Press **Turn on incoming messages** again. A different account needs its own.",
      "If it shows as pending, choose a 6-digit PIN here and press **Activate**.",
    ],
    note: "A number that is in use in the WhatsApp app usually has to be removed from the app first, and its chats do not move over. A spare number is safest.",
  },
  instagramAccount: {
    title: "Get your Instagram account ready",
    link: META_BUSINESS,
    steps: [
      "In the Instagram app, switch to a **professional account** (Business or Creator). It is free.",
      "In Meta Business Settings, under **Accounts**, open **Instagram accounts** and add yours.",
      "Use the same business portfolio that your Meta app belongs to.",
    ],
  },
  instagramApp: {
    title: "Where these go in Meta",
    link: META_APPS,
    steps: [
      "Open your app. The one you made for WhatsApp can be used here too. Add **Instagram** and **Facebook Login for Business** if they are missing.",
      "Open **Facebook Login for Business**, then **Settings**. Paste the redirect address into **Valid OAuth Redirect URIs** and save.",
      "Open the webhook settings for Instagram. Paste the callback URL and verify token, then press **Verify and save**.",
      "Switch on **messages**, **messaging_postbacks** and **comments**. They all start switched off.",
    ],
  },
  instagramConfig: {
    title: "Where to find these three",
    link: META_APPS,
    steps: [
      "**App ID** and **App secret**: in your app, open **App settings**, then **Basic**.",
      "**Configuration ID**: open **Facebook Login for Business**, then **Configurations**, and press **Create configuration**.",
      "For the token type, choose **System-user access token**, and set it to never expire if Meta offers it.",
      "For assets, choose Instagram accounts.",
      "Add these permissions: **instagram_basic**, **instagram_manage_messages** and **instagram_manage_comments**. To publish posts and see reach from here, also add **instagram_content_publish** and **instagram_manage_insights**.",
      "Press **Create** and copy the ID it shows.",
    ],
  },
};

/** Passing every step on a test number is not the same as being ready for customers. */
export const BEFORE_CUSTOMERS = {
  checks: [
    "Your own number is connected, not Meta's test number.",
    "The access token is a permanent one. A temporary token stops within about a day.",
    "Your Meta app is published.",
    "Your WhatsApp account has a payment method in Meta.",
  ],
  ownAiCheck: "Billing is on at your AI provider.",
  guides: ["realNumber", "permanentToken", "publish"],
};

/** What a client has ready when we do the Meta side for them. */
export const CLIENT_NEEDS = [
  ["Your Facebook account", "The normal one you log in with."],
  ["A phone number", "One that is not on WhatsApp. A new SIM is best."],
  ["A bank card", "Meta charges you directly for messages."],
  ["A link to your privacy policy", "Meta asks for it. No website? Tell us before the call."],
];

/** What each saved key is, how long it lasts and where to change it. */
export const KEY_LIST = [
  { id: "ai", name: "AI key", life: "Until you delete it, or your credit runs out", href: "/settings/ai" },
  { id: "token", name: "WhatsApp access token", life: "Permanent, 60 days or about a day, as chosen in Meta", href: "/whatsapp/connection" },
  { id: "secret", name: "Meta app secret", life: "Until you reset it in Meta", href: "/whatsapp/connection" },
  { id: "verify", name: "WhatsApp verify token", life: "Until you make a new one here", href: "/whatsapp/connection" },
  { id: "instagram", name: "Instagram app details", life: "Until you change them in Meta", href: "/instagram/connection", optional: true },
];

export const FIXES = [
  {
    question: "The AI stopped answering",
    answer: "Test your key. The usual causes are used-up credit, a deleted key, or a model the provider has switched off.",
    href: "/settings/ai",
    label: "Test the AI key",
  },
  {
    question: "WhatsApp messages stopped arriving",
    answer: "Run the connection check. It names the part that is broken. An expired access token is the most common cause.",
    href: "/whatsapp/connection",
    label: "Check connection",
  },
  {
    question: "Meta says a message could not be delivered",
    answer: "Test numbers can only write to phones you added in Meta, under Step 1. Try it out. A real number also needs a payment method once the free replies are used up.",
    href: "/logs",
    label: "Open logs",
  },
  {
    question: "I want to change a key",
    answer: "Make the new key first, paste it over the old one here, and test it. Then delete the old one at Meta or your AI provider.",
  },
  {
    question: "A key was shared by mistake",
    answer: "Replace it now. Delete the AI key at your provider, reset the app secret in Meta, or revoke the system user's tokens. Then paste the new one here.",
  },
];
