/** The two videos. "client" is for AI included customers; "self" is Do it yourself, for the team and technical users. */
import { base, shot, win, row, btn, field, tick } from "./slides.js";
const need = (items, c = "") => `<div class="need ${c}">${items.map(([m, a, b], i) => `<section data-m="${m}"><i>${i + 1}</i><div><h3>${a}</h3><p>${b}</p></div></section>`).join("")}</div>`;
const list = (items) => `<div class="list">${items.map(([m, a, b]) => `<div data-m="${m}"><i>✓</i><p><b>${a}</b>${b ? `<span>${b}</span>` : ""}</p></div>`).join("")}</div>`;
const two = (a, b) => `<div class="two">${[a, b].map(([m, t, p, items]) => `<section data-m="${m}"><h3>${t}</h3><p>${p}</p><ul>${items.map((x) => `<li>${x}</li>`).join("")}</ul></section>`).join("")}</div>`;
/** A shared slide with some parts changed. `say` replaces the narration of single beats. */
const use = (id, ch, change = {}) => { const s = base.find((x) => x.id === id); if (!s) throw new Error("no slide " + id); const { say = {}, ...rest } = change; return { ...s, path: undefined, ch, beats: s.beats.map((b, i) => (say[i] ? { ...b, say: say[i] } : b)), ...rest }; };
const you = ["diy", "You do this"], we = ["included", "We do this for you"], us = ["both", "Together, on our call"];

const portfolio = win("business.facebook.com", null, `<h4>Create a business portfolio</h4>${field("Business portfolio name", "Bloom Salon", "name")}${field("Your name", "Asha Menon", "person")}${field("Business email", "asha@bloomsalon.example", "mail")}<div class="right">${btn("Create", "create")}</div>`);
const invite = win("Meta Business Settings", ["Business info", "People", "Partners"], `<div class="split"><h4>People</h4>${btn("Invite people", "invite")}</div>${field("Email", "the address we sent you", "mail")}<div class="opt" ><i></i>Basic access</div><div class="opt on" data-m="full"><i></i>Full control</div><div class="right">${btn("Send invitation", "send")}</div>`, "People");
const team = shot("team");

const client = { title: "Your setup, step by step", file: "ai-included", chapters: ["How it works", "Before our call", "On our call", "We finish it", "Go live"], slides: [
  { id: "cover", kind: "cover", title: "Your AI assistant on WhatsApp", sub: "What you do, what we do, and what happens next.",
    beats: [{ say: "Welcome! Here is how we set up your AI assistant on WhatsApp. We do the technical work. You do a few simple things." }] },
  { id: "split", ch: 0, kind: "wide", title: "We do the technical part", html: two(["you", "You", "A few simple things", ["Sign up in our app", "Open a free business account with Meta, and invite us", "Have a phone number and a card ready", "Tell us about your business"]], ["we", "We", "Everything technical", ["Set up Meta for you", "Connect your number", "Switch on the AI, and teach it your business", "Test it with you before customers write"]]),
    beats: [
      { mark: "you", say: "You sign up, open a free business account with Meta, and invite us. Then you tell us about your business." },
      { mark: "we", say: "We do the rest. We set up Meta, connect your number, switch on the AI, and teach it about your business." },
      { say: "You don't need a developer account. There are no keys to copy, and nothing to install." }] },
  { id: "ready", ch: 0, kind: "wide", title: "Have these ready", html: need([["fb", "Your Facebook account", "The normal one you log in with."], ["num", "A phone number", "One that is not on WhatsApp. A new SIM is best."], ["card", "A bank card", "Meta charges you directly for messages."], ["link", "Your privacy policy link", "Meta asks for it. No website? Tell us before the call."], ["facts", "Your business facts", "Prices, opening hours, address and rules."], ["ask", "Common questions", "What do customers ask you most?"]]),
    beats: [
      { mark: "fb,num", say: "Have these ready. Your normal Facebook account, and a phone number that is not on WhatsApp. A new SIM is best, and your old number carries on as it is." },
      { mark: "card,link", say: "A bank card, because Meta charges you directly for messages. And the link to your privacy policy. If you don't have one, tell us before the call." },
      { mark: "facts,ask", say: "And your prices, opening hours, address, and the questions customers ask most. A photo of your price list is fine." }] },
  use("signup", 1, { tag: you, steps: ["Open the address above and choose <b>Create account</b>.", "Enter your <b>business name</b> and your own name.", "Choose <b>AI included</b>.", "Enter your email and a password, then press <b>Create account</b>."], note: "Then send us your business name, so we know you have signed up.",
    beats: [
      { on: 0, v: shot("signup", [0, 0, 384, 296]), mark: "tab", say: "First, create your account. Open the web address on the screen, and choose Create account." },
      { on: 1, v: shot("signup", [0, 0, 384, 296]), mark: "business,name", say: "Enter your business name, the way customers know it, and your own name." },
      { on: 2, v: shot("signup", [0, 296, 384, 412]), mark: "included", say: "Choose AI included." },
      { on: 3, v: shot("signup", [0, 706, 384, 254]), mark: "email,password,create", say: "Add your email and a password only you know, and press Create account." },
      { note: 1, v: shot("signup", [0, 706, 384, 254]), say: "Then send us a message with your business name, so we know you have signed up." }] }),
  { id: "leave", ch: 1, tag: we, title: "Leave these steps to us", steps: ["You will see a list of setup steps.", "Some mention Meta apps and keys. <b>We do those.</b>", "You can close the page now."],
    beats: [
      { on: 0, v: shot("ai-waiting"), say: "After you sign up, you see a list of setup steps." },
      { on: 1, v: shot("ai-waiting"), say: "Some of them mention Meta apps and keys. Leave those to us. You can close the page now." }] },
  { id: "portfolio", ch: 1, tag: you, title: "Open your free Meta business account", link: "business.facebook.com", mock: 1, v: portfolio, steps: ["Open the address above and log in with <b>Facebook</b>.", "Enter your business name, your name and your email.", "Press <b>Create</b>, then confirm the email Meta sends you."], note: "Already have one for your Facebook page or adverts? Use that.",
    beats: [
      { on: 0, say: "Next, Meta. Open business dot facebook dot com, and log in with your normal Facebook account." },
      { on: 1, mark: "name,person,mail", say: "Create a business portfolio. That is Meta's name for a business account. Enter your business name, your own name, and your email." },
      { on: 2, mark: "create", say: "Press Create, and confirm the email Meta sends you." },
      { note: 1, say: "If you already have one, for your Facebook page or your adverts, use that." }] },
  { id: "invite", ch: 1, tag: you, title: "Invite us", link: "business.facebook.com/latest/settings", mock: 1, v: invite, steps: ["Open <b>Settings</b>, then <b>People</b>.", "Press <b>Invite people</b> and enter the email we sent you.", "Choose <b>Full control</b>, so we can do the setup.", "Send the invitation."], note: "The account stays yours, and you can remove us at any time. Never send anyone your password, not even us.",
    beats: [
      { on: 0, mark: "nav-People", say: "Now invite us, so we can do the technical part. Open Settings, then People." },
      { on: 1, mark: "invite,mail", say: "Press Invite people, and enter the email address we sent you." },
      { on: 2, mark: "full", say: "Choose Full control. We need it to set up WhatsApp for you." },
      { on: 3, mark: "send", say: "Then send the invitation. That's everything before our call." },
      { note: 1, say: "The account stays yours, and you can remove us at any time. And never send anyone your password. Not even us." }] },
  { id: "team", ch: 2, tag: us, title: "Let us into your app account", where: "Settings → Team", steps: ["Enter the <b>name and email</b> we give you.", "Set the role to <b>Admin</b>.", "Choose a <b>temporary password</b> for us, and press <b>Add member</b>."], note: "This is a separate login. Your own password stays private.",
    beats: [
      { on: 0, v: team, mark: "name,email", say: "On our call, we start in the app. Open Settings, then Team, and enter the name and email we give you." },
      { on: 1, v: team, mark: "role", say: "Set the role to Admin." },
      { on: 2, v: team, mark: "password,add", say: "Choose a temporary password for us, and press Add member. We change it when we sign in. Your own password stays private." }] },
  { id: "code", ch: 2, tag: us, title: "Add your phone number", link: "business.facebook.com/latest/whatsapp_manager", mock: 1, v: base.find((s) => s.id === "meta-number").v, steps: ["We set up Meta <b>while you watch</b>.", "Your phone gets a code. <b>You type it in.</b>", "You add your <b>bank card</b> in Meta."], note: "Meta includes 1,000 free replies a month, then charges your card.",
    beats: [
      { on: 0, say: "Next, we set up Meta, inside your own business account. You can watch, but you don't have to do anything." },
      { on: 1, mark: "code", say: "When we add your number, Meta sends a code to that phone. You type it in yourself, so keep the phone near you." },
      { on: 2, mark: "pay", say: "Then you add your bank card in Meta. You enter it yourself, so we never handle the card number." },
      { note: 1, say: "Meta includes a thousand free replies every month. After that, it charges your card." }] },
  { id: "finish", ch: 3, kind: "wide", tag: we, title: "Now we take over", html: list([["a", "Connect your number to the app", "And check that messages arrive."], ["b", "Switch on your AI", "It comes with your account."], ["c", "Teach it your business", "From the prices, hours and answers you sent us."], ["d", "Test it", "Before any customer sees it."]]),
    beats: [
      { mark: "a,b", say: "After the call, it's our turn. We connect your number, check that messages arrive, and switch on your AI." },
      { mark: "c,d", say: "Then we add your prices, hours, and answers, and test everything. We tell you when it is ready." }] },
  use("teach", 4, { tag: you, title: "Check what the AI knows", steps: ["Open <b>Knowledge</b> and read what we added.", "Is a price or an opening time wrong? <b>Correct it here.</b>", "Press <b>Save</b>. The AI uses the new facts from then on."], note: "Changed your prices? Update them here, or just tell us.",
    say: { 0: "When we are done, check our work. Open Knowledge, and read what we added.", 1: "The AI answers from these facts. If a price or an opening time is wrong, correct it here.", 2: "Press Save, and the AI uses the new facts from then on." } }),
  use("inbox", 4, { tag: ["both", "Together"], say: { 0: "Now try it like a customer. From another phone, ask a price, your opening hours, and something it cannot know.", 1: "Then ask to talk to a person. You can read every chat in your Inbox.", 2: "To answer someone yourself, press Take over. The AI stays quiet in that chat until you hand it back." } }),
  use("replies", 4, { tag: you, title: "You are in control", steps: ["Open <b>WhatsApp</b> in the menu.", "Switch <b>AI replies</b> off or on at any time."], note: undefined, say: { 0: "You are always in control. Open WhatsApp in the menu.", 1: "Here you can switch AI replies off, or on again, at any time." } }),
  { id: "share", ch: 4, kind: "wide", tag: you, title: "Tell your customers", html: need([["a", "Share the new number", "On Instagram, Google, your website and your door."], ["b", "Use your old number too", "Mention the new one in its away message."], ["c", "Read the chats", "Every day in the first week."], ["d", "Tell us what to fix", "We correct the answers with you."]]),
    beats: [
      { mark: "a,b", say: "Happy with it? Share the new number on Instagram, Google, and your website. You can also mention it in your old number's away message." },
      { mark: "c,d", say: "In the first week, read the chats every day. If an answer could be better, tell us, and we'll fix it with you." }] },
  { id: "end", kind: "cover", title: "Ready to start?", sub: "Sign up, choose AI included, and send us your business name. We take it from there.",
    beats: [{ say: "Ready to start? Sign up, choose AI included, and send us your business name. We'll take it from there." }] },
] };

const mine = ["both", "Do it yourself"], cl = ["diy", "For a client"];
const same = ["guide", "ai-diy1", "ai-diy2", "meta-app", "meta-number", "meta-secret", "meta-user", "meta-token", "keys", "account", "number", "incoming", "webhook", "publish", "test", "teach"];
const at = { guide: 1, "ai-diy1": 2, "ai-diy2": 2, keys: 4, account: 4, number: 4, incoming: 4, webhook: 4, publish: 4, test: 4, teach: 5 };
const plain = Object.fromEntries(same.map((id) => [id, (c = {}) => use(id, at[id] ?? 3, { tag: mine, ...c })]));
const self = { title: "Do it yourself", file: "do-it-yourself", chapters: ["Start here", "Account", "AI key", "Set up Meta", "Connect number", "Go live", "For a client"], slides: [
  { id: "cover", kind: "cover", title: "Do it yourself setup", sub: "For your own business, or for a client, with your own developer account.",
    beats: [{ say: "This is the full setup, for people who want to do it themselves. You can use it for your own business, or to set up a client with your own developer account." }] },
  { id: "who", ch: 0, kind: "wide", tag: mine, title: "Who is it for?", html: two(["own", "Your own business", "Everything is yours", ["Your account in our app", "Your Meta business portfolio and app", "Your phone number and card", "Your AI key"]], ["cl", "A client", "They own it, you set it up", ["Their account in our app, with you as Admin", "Their portfolio, and a new app made with your developer login", "Their phone number and card", "Their AI key, or AI included"]]),
    beats: [
      { mark: "own", say: "For your own business, everything is yours: the account, the Meta app, the number, and the AI key." },
      { mark: "cl", say: "For a client, they own everything, and you do the work. You log in to Meta with your own developer account." },
      { say: "The steps are the same for both. The last part of this video shows what changes for a client, so watch that before you start one." }] },
  { id: "ready", ch: 0, kind: "wide", tag: mine, title: "Have these ready", html: need([["fb", "A Facebook account", "To become a Meta developer. It is free."], ["num", "A phone number", "Not on WhatsApp, and able to receive an SMS or a call."], ["card", "A bank card", "For Meta's charges, and for the AI."], ["links", "Two web links", "The privacy policy, and how people can have their data deleted."], ["facts", "The business facts", "Prices, opening hours, address, and common questions."], ["ai", "A Google or OpenAI account", "For the AI key."]]),
    beats: [
      { mark: "fb,num", say: "Have these ready. A Facebook account, which you will register as a developer. And a phone number that is not on WhatsApp." },
      { mark: "card,links", say: "A bank card, and two web links: the privacy policy, and a page that says how people can have their data deleted." },
      { mark: "facts,ai", say: "The prices and opening hours of the business. And a Google or OpenAI account for the AI." }] },
  use("signup", 1, { tag: mine, steps: ["Open the address above and choose <b>Create account</b>.", "Enter the <b>business name</b> and your own name.", "Choose <b>Do it yourself</b>.", "Enter your email and a password, then press <b>Create account</b>."],
    beats: [
      { on: 0, v: shot("signup-diy", [0, 0, 384, 296]), mark: "tab", say: "Open the web address on the screen, and choose Create account." },
      { on: 1, v: shot("signup-diy", [0, 0, 384, 296]), mark: "business,name", say: "Enter the business name, the way customers know it, and your own name." },
      { on: 2, v: shot("signup-diy", [0, 296, 384, 412]), mark: "diy", say: "Choose Do it yourself." },
      { on: 3, v: shot("signup-diy", [0, 706, 384, 254]), mark: "email,password,create", say: "Add your email and a password, and press Create account. You can start straight away." }] }),
  plain.guide(), plain["ai-diy1"]({ say: { 0: "First, the AI key. Google Gemini is the quickest. Open Google AI Studio, and sign in." } }), plain["ai-diy2"](),
  { ...use("map", 3), tag: mine, html: base.find((s) => s.id === "map").html.replace(/<div class="call">.*?<\/div>/, ""),
    beats: [{ mark: "a,b,c", say: "Now the longest part: Meta. You need three things from there. An app secret, an access token, and an account I D." }, { say: "Never send these by chat or email. Copy them straight from Meta into the app." }] },
  ...["meta-app", "meta-number", "meta-secret", "meta-user", "meta-token", "keys", "account", "number", "incoming", "webhook", "publish", "test", "teach"].map((id) => plain[id]()),
  use("replies", 5, { tag: mine, note: undefined }), use("inbox", 5, { tag: mine }),
  { id: "before", ch: 5, kind: "wide", tag: mine, title: "Before real customers write", html: list([["a", "The real number is connected", "Not Meta's test number."], ["b", "The access token is permanent", "A temporary one stops within about a day."], ["c", "The Meta app is published", ""], ["d", "The WhatsApp account has a payment method", ""], ["e", "Billing is on at the AI provider", ""]]),
    beats: [
      { mark: "a,b", say: "One last check before real customers write. The real number is connected, not Meta's test number. And the access token is a permanent one." },
      { mark: "c,d,e", say: "The Meta app is published, and has a payment method. And billing is on at your AI provider." }] },
  use("fix", 5, { tag: mine }),
  { id: "c-own", ch: 6, kind: "wide", tag: cl, title: "Setting up a client", html: two(["them", "The client keeps", "Everything important", ["Their account in our app, with their own email", "Their Meta business portfolio", "Their number, their card and their Meta app"]], ["you", "You bring", "Only the work", ["Your own Meta developer login", "Admin access that they give you", "No passwords from them, ever"]]),
    beats: [
      { mark: "them", say: "Now, what changes for a client. The client owns everything: the account in our app, the Meta business portfolio, the number, and the card." },
      { mark: "you", say: "You bring your own developer login. The client doesn't need one. They invite you, so never ask for their password." }] },
  { id: "c-access", ch: 6, tag: cl, title: "Get access in two places", steps: ["<b>In Meta:</b> they open Settings → People and invite you with <b>Full control</b>.", "<b>In our app:</b> they open Settings → Team and add you as <b>Admin</b>."], note: "An email works for only one business in our app. Use a different one for each client.",
    beats: [
      { on: 0, v: invite, mark: "invite,full", say: "You need access in two places. In Meta, the client opens Settings, then People, and invites you with full control." },
      { on: 1, v: team, mark: "email,role", say: "In our app, the client signs up first. Then they open Settings, Team, and add you as an Admin." },
      { note: 1, v: team, say: "An email works for only one business in our app, so use a different one for each client." }] },
  { id: "c-app", ch: 6, tag: cl, title: "Make a new app for each client", link: "developers.facebook.com/apps", mock: 1, steps: ["Log in with <b>your own</b> developer account.", "Press <b>Create app</b>, and name it after the client.", "Choose the <b>client's portfolio</b>, not yours. Check this twice."], note: "Do not reuse your own app. Meta blocks it from other businesses until your business is verified and the app is approved.",
    v: win("developers.facebook.com/apps", null, `<div class="split"><h4>Create an app</h4>${btn("Create app", "create")}</div>${field("App name", "Bloom Salon", "name")}<h4 class="s">Business portfolio</h4><div class="opt"><i></i>Your own business</div><div class="opt on" data-m="port"><i></i>Bloom Salon &nbsp;(your client)</div><div class="right">${btn("Next", "next")}</div>`),
    beats: [
      { on: 0, say: "Then open Meta for Developers, with your own login." },
      { on: 1, mark: "create,name", say: "Create a new app for this client, and name it after them." },
      { on: 2, mark: "port", say: "When Meta asks for the business portfolio, choose the client's, not yours. Check this twice." },
      { note: 1, say: "Don't reuse an app you already have. Meta blocks it from other businesses, until your own business is verified and the app is approved." }] },
  { id: "c-rest", ch: 6, kind: "wide", tag: cl, title: "Then follow the same steps", html: list([["a", "Work inside the client's account", "Sign in to our app with the login they made for you."], ["b", "Paste the client's own keys", "One app and one set of keys for each client. Never mix them."], ["c", "The client types the code and adds the card", "Do this together on a call."], ["d", "AI key: theirs, or AI included", "With AI included, skip the key. We approve the account instead."]]),
    beats: [
      { mark: "a,b", say: "From there, follow the same steps, inside the client's account. Each client has their own app and their own keys. Never mix them." },
      { mark: "c", say: "Do the phone number on a call, because the client has to type in Meta's code, and add their own card." },
      { mark: "d", say: "For the AI, the client can use their own key. Or they choose AI included when they sign up. Then you skip the key, and we approve the account." }] },
  { id: "end", kind: "cover", title: "You're live.", sub: "Read the chats every day for the first week, and correct the knowledge. The setup guide is always in the Help menu.",
    beats: [{ say: "And that's it. Read the chats every day in the first week, and correct the knowledge as you go. The setup guide is always in the Help menu." }] },
] };
export const decks = { client, self };
export const beatsOf = (d) => d.slides.flatMap((s) => s.beats.map((b, i) => ({ s, b, i, last: i === s.beats.length - 1 })));
