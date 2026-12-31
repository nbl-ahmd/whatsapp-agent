/**
 * Slides both videos can share (decks.js puts the videos together): words, pictures and narration. Each beat is one picture in
 * the video: `on` is the step being explained, `mark` is where to look.
 * Steps follow src/config/setupGuide.js. Change them there first, then here.
 */
const APP = "whatsapp-agent-nine-sandy.vercel.app";
export const shot = (name, view) => ({ shot: name, view });
export const win = (url, side, body, on) => ({ html: `<div class="win"><div class="bar"><i></i><i></i><i></i><span>${url}</span></div><div class="in">${side ? `<nav>${side.map((s) => `<p data-m="nav-${s}" class="${s === on ? "on" : ""}">${s}</p>`).join("")}</nav>` : ""}<main>${body}</main></div></div>` });
export const row = (a, b, m) => `<div class="row" ${m ? `data-m="${m}"` : ""}><span>${a}</span><b>${b}</b></div>`;
export const btn = (t, m, c = "") => `<span class="btn ${c}" data-m="${m}">${t}</span>`;
export const field = (l, v, m, c = "") => `<div class="f" data-m="${m}"><label>${l}</label><div class="${c}">${v}</div></div>`;
export const tick = (t, m) => `<div class="tick" ${m ? `data-m="${m}"` : ""}><i>✓</i>${t}</div>`;
const APPNAV = ["Dashboard", "Use cases", "App settings", "Publish"], BIZNAV = ["People", "Apps", "WhatsApp accounts", "System users"];
const both = "both", inc = "included", diy = "diy";


export const base = [
  { id: "cover", kind: "cover", title: "How to set up WhatsApp&nbsp;Agent", sub: "From sign-up to your first AI reply, one step at a time.",
    beats: [{ say: "Welcome! This guide takes you from sign-up to your first AI reply on WhatsApp, one step at a time." }] },

  { id: "choose", ch: 0, path: both, title: "Two ways to start", kind: "wide",
    html: `<div class="two"><section data-m="inc"><h3>AI included</h3><p>The AI comes with your account.</p><ul><li><b>You connect</b>Your Meta account</li><li><b>You pay Meta</b>Directly, for messages</li><li><b>Ready</b>After we approve your account</li><li><b>Good for you if</b>You want fewer things to set up</li></ul></section><section data-m="diy"><h3>Do it yourself</h3><p>You bring your own AI account.</p><ul><li><b>You connect</b>Your Meta account and a Google or OpenAI account</li><li><b>You pay</b>Meta and the AI provider, directly</li><li><b>Ready</b>Straight away</li><li><b>Good for you if</b>You want your own AI bill and settings</li></ul></section></div>`,
    beats: [
      { mark: "inc", say: "There are two ways to start. With AI included, the AI comes with your account. You connect your Meta account, and we approve you first." },
      { mark: "diy", say: "With Do it yourself, you also bring your own Google or OpenAI account, and you pay that company directly. You can start straight away." },
      { say: "Everything else is the same. So watch the label at the top of the screen. It tells you which option each step is for." }] },

  { id: "ready", ch: 0, path: both, title: "Have these ready", kind: "wide",
    html: `<div class="need">${[["A Facebook account", "To create a free Meta app. Use one you will keep.", "fb"], ["A phone number", "Best is one that is not on WhatsApp. It must receive an SMS or a call.", "num"], ["A bank card", "For Meta's own charges. Do it yourself also needs it for the AI.", "card"], ["Two web links", "Your privacy policy, and how people can have their data deleted.", "links"], ["Your business facts", "Prices, opening hours, address, and what customers ask most.", "facts"], ["A Google or OpenAI account", "Only for Do it yourself.", "ai"]].map(([a, b, m], i) => `<section data-m="${m}"><i>${i + 1}</i><div><h3>${a}</h3><p>${b}</p></div></section>`).join("")}</div>`,
    beats: [
      { mark: "fb,num", say: "Before you begin, have a Facebook account, and a phone number that is not already used on WhatsApp. A new SIM is safest." },
      { mark: "card,links", say: "You also need a bank card for Meta, and two web links: your privacy policy, and a page that says how people can have their data deleted." },
      { mark: "facts,ai", say: "Write down your prices and opening hours. And for Do it yourself, have a Google or OpenAI account." }] },

  { id: "signup", ch: 1, path: both, title: "Sign up", link: APP, steps: ["Open the address above and choose <b>Create account</b>.", "Enter your <b>business name</b> and your own name.", "Choose <b>AI included</b> or <b>Do it yourself</b>.", "Enter your email and a password, then press <b>Create account</b>."],
    beats: [
      { on: 0, v: shot("signup", [0, 0, 384, 296]), mark: "tab", say: "Open the web address on the screen, and choose Create account." },
      { on: 1, v: shot("signup", [0, 0, 384, 296]), mark: "business,name", say: "Enter your business name, the way customers know it, and your own name." },
      { on: 2, v: shot("signup", [0, 296, 384, 412]), mark: "diy,included", say: "Then choose how you want to get set up: AI included, or Do it yourself." },
      { on: 3, v: shot("signup", [0, 706, 384, 254]), mark: "email,password,create", say: "Add your email and a password only you know, and press Create account." }] },

  { id: "guide", ch: 1, path: both, title: "Your setup guide opens", steps: ["Every step is here, <b>in order</b>.", "Each step shows <b>where to find</b> what it asks for.", "Steps <b>tick themselves</b> when they work. Stop at any time and carry on later."],
    beats: [
      { on: 0, v: shot("guide"), say: "You land on your setup guide. Every step is here, in order." },
      { on: 1, v: shot("guide"), mark: "next", say: "Open a step to see where to find what it asks for." },
      { on: 2, v: shot("guide"), mark: "progress", say: "Steps tick themselves when they really work, so you can stop, and carry on later." }] },

  { id: "ai-inc", ch: 2, path: inc, title: "We switch on the AI for you", steps: ["You need <b>no AI key</b>. There is nothing to paste.", "<b>Send us your business name</b>, so we know you signed up.", "<b>Carry on</b> with the next steps while you wait.", "When it is on, the step turns green: <b>AI included</b>."],
    beats: [
      { on: 0, v: shot("ai-waiting"), mark: "ai", say: "If you chose AI included, there is no AI key to find. We switch the AI on for you." },
      { on: 1, v: shot("ai-waiting"), mark: "ai", say: "Send us a message with your business name, so we know you have signed up." },
      { on: 2, v: shot("ai-waiting"), say: "You don't have to wait for us. Carry on with the Meta steps." },
      { on: 3, v: shot("ai-included"), mark: "ai", say: "Once we approve your account, this step turns green, and the AI is ready." }] },

  { id: "ai-diy1", ch: 2, path: diy, title: "Get your AI key", link: "aistudio.google.com/apikey", mock: 1, steps: ["Sign in with a <b>Google account</b> and accept the terms.", "Press <b>Create API key</b>, then copy the key.", "Before real customers write to you, press <b>Set up billing</b>."], note: "OpenAI works too. The setup guide has the steps for both. Pick one.",
    v: win("aistudio.google.com/apikey", null, `<h4>API keys</h4><div class="right">${btn("Create API key", "create")}</div><div class="table">${row("Bloom Salon", "AIza••••••••••••&nbsp; <u>Copy</u>", "key")}${row("Billing", `<span class="btn ghost" data-m="bill">Set up billing</span>`)}</div>`),
    beats: [
      { on: 0, say: "If you chose Do it yourself, you need an AI key. Google Gemini is the quickest. Open Google AI Studio, and sign in." },
      { on: 1, mark: "create,key", say: "Press Create API key, and copy it. Treat it like a password, and never send it by chat or email." },
      { on: 2, mark: "bill", say: "Before real customers write to you, set up billing there. On the free tier, Google limits how much you can use, and people may read the chats." }] },

  { id: "ai-diy2", ch: 2, path: diy, title: "Paste the key in the app", where: "Settings → AI provider", steps: ["Choose <b>Google Gemini</b>. The model is filled in for you.", "Paste your key under <b>API key</b>.", "Press <b>Save and test</b>. It should say <b>Working</b>."],
    beats: [
      { on: 0, v: shot("ai-key"), mark: "service", say: "Back in the app, open Settings, then AI provider, and choose Google Gemini." },
      { on: 1, v: shot("ai-key"), mark: "key", say: "Paste your key here." },
      { on: 2, v: shot("ai-key"), mark: "save", extra: "ai-works", say: "Then press Save and test. When it says Working, your AI is ready. A new key can take a minute, so try again if it is refused." }] },

  { id: "map", ch: 3, path: both, title: "What we need from Meta", kind: "wide",
    html: `<div class="need three"><section data-m="a"><i>1</i><div><h3>App secret</h3><p>Proves that messages really come from Meta.</p></div></section><section data-m="b"><i>2</i><div><h3>Access token</h3><p>Lets the app send messages from your number.</p></div></section><section data-m="c"><i>3</i><div><h3>Account ID</h3><p>Tells the app where your number is.</p></div></section></div><div class="call">Chose <b>AI included</b>? You can do this part yourself, or with us on a call.</div><div class="call warn">Never send these by chat or email, and never share your password. Copy them straight from Meta into the app.</div>`,
    beats: [
      { mark: "a,b,c", say: "Now the longest part: Meta. We need three things from there. An app secret, an access token, and an account I D." },
      { say: "If you chose AI included, you can do this yourself, or with us on a call. Never send these keys by chat or email. Copy them straight into the app." }] },

  { id: "meta-app", ch: 3, path: both, title: "Create your Meta app", link: "developers.facebook.com/apps", mock: 1, steps: ["Log in with Facebook. The first time, <b>register as a developer</b>. It is free.", "Press <b>Create app</b>. Enter a name and your email.", "Choose <b>Connect with customers through WhatsApp</b>.", "Choose your <b>business portfolio</b>, or create one. Press <b>Next</b> until it is done."],
    v: win("developers.facebook.com/apps", null, `<div class="split"><h4>Create an app</h4>${btn("Create app", "create")}</div>${field("App name", "Bloom Salon", "name")}<div class="opt on" data-m="use"><i></i>Connect with customers through WhatsApp</div><div class="opt"><i></i>Other use cases</div>${field("Business portfolio", "Bloom Salon", "port", "sel")}<div class="right">${btn("Next", "next")}</div>`),
    beats: [
      { on: 0, say: "Open Meta for Developers, and log in with Facebook. The first time, Meta asks you to register as a developer. It is free." },
      { on: 1, mark: "create,name", say: "Press Create app, then enter a name and your email." },
      { on: 2, mark: "use", say: "For the use case, choose: Connect with customers through WhatsApp." },
      { on: 3, mark: "port,next", say: "Choose your business portfolio, or create one. That is where Meta keeps your business. Then press Next until the app is created." }] },

  { id: "meta-number", ch: 3, path: both, title: "Add your phone number", link: "business.facebook.com/latest/whatsapp_manager", mock: 1, steps: ["Open <b>Account tools</b>, then <b>Phone numbers</b>, and add your number.", "Enter the name customers will see, then the <b>code</b> Meta sends you.", "Add a <b>payment method</b> for your WhatsApp account in Meta Business Settings."], note: "Is the number in the WhatsApp app now? It usually has to be removed there first, and its chats do not move over.",
    v: win("WhatsApp Manager", ["Overview", "Account tools", "Phone numbers"], `<div class="split"><h4>Phone numbers</h4>${btn("Add phone number", "add")}</div>${field("Name customers will see", "Bloom Salon", "name")}${field("Code from Meta", "4 8 2 &nbsp;– – –", "code")}<div class="table">${row("Payment method", "Card added", "pay")}</div>`, "Phone numbers"),
    beats: [
      { on: 0, mark: "add", say: "Next, add your number. In WhatsApp Manager, open Account tools, then Phone numbers." },
      { on: 1, mark: "name,code", say: "Enter the name customers will see, and type in the code Meta sends by SMS or call." },
      { on: 2, mark: "pay", say: "Add a payment method too. Meta includes a thousand free replies a month for each number. After that, it stops delivering them if there is no card." },
      { note: 1, say: "One warning. A number that is used in the WhatsApp app usually has to be removed there first, and its chats do not move over. That's why a spare number is safest." }] },

  { id: "meta-secret", ch: 3, path: both, title: "Copy the app secret", link: "developers.facebook.com/apps", mock: 1, steps: ["Open your app, then <b>App settings</b> and <b>Basic</b>.", "Next to <b>App secret</b>, press <b>Show</b>, and copy it."], note: "It has 32 letters and numbers. The App ID above it is shorter, and is not the secret.",
    v: win("developers.facebook.com/apps", APPNAV, `<h4>Basic</h4>${field("App ID", "1234 5678 9012 345", "id")}<div class="split end">${field("App secret", "••••••••••••••••••••••••••••••••", "secret")}${btn("Show", "show", "ghost")}</div>`, "App settings"),
    beats: [
      { on: 0, mark: "nav-App settings", say: "Now the first key. Open your Meta app, and choose App settings, then Basic." },
      { on: 1, mark: "secret,show", say: "Next to App secret, press Show, and copy it. It has thirty-two letters and numbers. The shorter App I D above it is something else." }] },

  { id: "meta-user", ch: 3, path: both, title: "Create a system user", link: "business.facebook.com/latest/settings", mock: 1, steps: ["Under <b>Users</b>, open <b>System users</b> and press <b>Add</b>. The role <b>Employee</b> is enough.", "Press <b>Assign assets</b>. Choose your app and switch on <b>Manage app</b>.", "In the same window, choose your <b>WhatsApp account</b> and switch on full control. Save."], note: "Assign both. If one is missing, the token will not work.",
    v: win("Meta Business Settings", BIZNAV, `<div class="split"><h4>System users</h4>${btn("Add", "add")}</div><div class="table">${row("whatsapp-agent", "Employee", "user")}</div><div class="split"><h4 class="s">Assets</h4>${btn("Assign assets", "assign", "ghost")}</div>${tick("App: Bloom Salon &nbsp;·&nbsp; <b>Manage app</b>", "app")}${tick("WhatsApp account: Bloom Salon &nbsp;·&nbsp; <b>Full control</b>", "waba")}`, "System users"),
    beats: [
      { on: 0, mark: "nav-System users,add", say: "The second key is the access token. In Meta Business Settings, open System users, and add one. Any name works." },
      { on: 1, mark: "assign,app", say: "Press Assign assets. Choose your app, and switch on Manage app." },
      { on: 2, mark: "waba", say: "In the same window, choose your WhatsApp account, and give full control. You need both. If one is missing, the token will not work." }] },

  { id: "meta-token", ch: 3, path: both, title: "Generate the access token", link: "business.facebook.com/latest/settings", mock: 1, steps: ["Press <b>Generate token</b> and choose your app.", "For the expiry, choose <b>Never</b> if Meta offers it.", "Tick the <b>three permissions</b>.", "Generate it and <b>copy it straight away</b>. Meta does not show it again."], note: "Only 60 days on offer? Make a new token before then, or your number stops answering.",
    v: win("Meta Business Settings", BIZNAV, `<h4>Generate token</h4><div class="split">${field("App", "Bloom Salon", "app", "sel")}${field("Expiry", "Never", "never", "sel")}</div><div data-m="perm" class="perm">${tick("business_management")}${tick("whatsapp_business_management")}${tick("whatsapp_business_messaging")}</div><div class="right">${btn("Generate token", "gen")}</div>`, "System users"),
    beats: [
      { on: 0, mark: "app", say: "Now press Generate token, and choose your app." },
      { on: 1, mark: "never", say: "For the expiry, choose Never, if Meta offers it. If you can only pick sixty days, set a reminder to make a new one." },
      { on: 2, mark: "perm", say: "Tick these three permissions: business management, WhatsApp business management, and WhatsApp business messaging." },
      { on: 3, mark: "gen", say: "Generate the token, and copy it straight away. Meta does not show it again." }] },

  { id: "keys", ch: 4, path: both, title: "Paste both keys", where: "WhatsApp → Connection", steps: ["Paste the token under <b>Access token</b>. It starts with EAA.", "Paste the secret under <b>App secret</b>.", "Press <b>Save keys</b>. They are stored encrypted and never shown again."],
    beats: [
      { on: 0, v: shot("keys"), mark: "token", say: "Back in WhatsApp Agent, open WhatsApp, then Connection. Paste the access token here." },
      { on: 1, v: shot("keys"), mark: "secret", say: "Paste the app secret here." },
      { on: 2, v: shot("keys"), mark: "save", say: "And press Save keys. They are stored encrypted, and never shown again." }] },

  { id: "account", ch: 4, path: both, title: "Copy the account ID", link: "developers.facebook.com/apps", mock: 1, steps: ["Open your app, then <b>Use cases</b>, and press <b>Customize</b> next to WhatsApp.", "Open <b>API Setup</b>.", "Copy the <b>WhatsApp Business Account ID</b>."], note: "The Phone number ID next to it looks similar, but it does not work here.",
    v: win("developers.facebook.com/apps", APPNAV, `<h4>API Setup</h4>${field("Phone number ID", "1055 0000 0000 142", "phone")}<div class="no" data-m="no">Not this one</div>${field("WhatsApp Business Account ID", "1042 0000 0000 142 &nbsp;<u>Copy</u>", "waba")}`, "Use cases"),
    beats: [
      { on: 0, mark: "nav-Use cases", say: "One more thing from Meta. In your app, open Use cases, and press Customize next to WhatsApp." },
      { on: 2, mark: "waba", say: "Open API Setup, and copy the WhatsApp Business Account I D." },
      { note: 1, mark: "phone,no", say: "Be careful here. The Phone number I D looks similar, but it does not work." }] },

  { id: "number", ch: 4, path: both, title: "Connect your number", where: "WhatsApp → Connection", steps: ["Paste the account ID and press <b>Find numbers</b>.", "Press <b>Connect</b> next to your number.", "If it shows as <b>pending</b>, choose a 6-digit PIN and press <b>Activate</b>. Keep the PIN."],
    beats: [
      { on: 0, v: shot("number"), mark: "id,find", say: "Paste it into step two, and press Find numbers." },
      { on: 1, v: shot("number"), mark: "connect", say: "Your number appears. Press Connect." },
      { on: 2, v: shot("pin"), mark: "pin", extra: "connected", say: "If it shows as pending, choose a six-digit pin, and press Activate. Keep that pin somewhere safe. Meta asks for it if you ever move the number." }] },

  { id: "incoming", ch: 4, path: both, title: "Get the address and token", where: "WhatsApp → Connection", steps: ["Copy the <b>Callback URL</b>.", "Press <b>Make a verify token</b>, and copy that too."], note: "Keep this page open. You come back to it in a moment.",
    beats: [
      { on: 0, v: shot("incoming"), mark: "url", say: "Now tell Meta where to send your messages. In step three, copy the callback U R L." },
      { on: 1, v: shot("incoming"), mark: "token", say: "Then make a verify token, and copy that too. Keep this page open." }] },

  { id: "webhook", ch: 4, path: both, title: "Paste them into Meta", link: "developers.facebook.com/apps", mock: 1, steps: ["In your Meta app, go to WhatsApp and open <b>Configuration</b>.", "Paste both values and press <b>Verify and save</b>.", "In the list of fields, switch on <b>messages</b>.", "Back in WhatsApp Agent, press <b>Turn on incoming messages</b>."],
    v: win("developers.facebook.com/apps", APPNAV, `<h4>Configuration</h4>${field("Callback URL", "https://whatsapp-agent-1ipz.onrender.com/api/…", "url")}<div class="split end">${field("Verify token", "••••••••••••••••", "vt")}${btn("Verify and save", "save")}</div><div class="table">${row("messages", `<em class="sw on"></em>`, "msg")}${row("message_echoes", `<em class="sw"></em>`)}</div>`, "Use cases"),
    beats: [
      { on: 0, say: "In your Meta app, go to WhatsApp again, and open Configuration." },
      { on: 1, mark: "url,vt,save", say: "Paste both values, and press Verify and save. If Meta refuses, make a new verify token and paste that one. The two must match exactly." },
      { on: 2, mark: "msg", say: "Then find the field called messages, and switch it on. This one is easy to miss." },
      { on: 3, v: shot("incoming"), mark: "turn", say: "Go back to WhatsApp Agent, and press Turn on incoming messages." }] },

  { id: "publish", ch: 4, path: both, title: "Publish your Meta app", link: "developers.facebook.com/apps", mock: 1, steps: ["Open your app and choose <b>Publish</b>.", "Fill in what Meta asks for: usually an icon, a category, and your two web links.", "Press <b>Publish</b>."], note: "Until the app is published, Meta may hold back real messages.",
    v: win("developers.facebook.com/apps", APPNAV, `<h4>Publish</h4>${tick("App icon", "icon")}${tick("Category", "cat")}${field("Privacy policy link", "https://bloomsalon.example/privacy", "priv")}${field("Data deletion link", "https://bloomsalon.example/delete", "del")}<div class="right">${btn("Publish", "pub")}</div>`, "Publish"),
    beats: [
      { on: 0, mark: "nav-Publish", say: "Now publish your Meta app. Until you do, Meta may hold back real messages." },
      { on: 1, mark: "icon,cat,priv,del", say: "It usually asks for an icon, a category, and the links to your privacy policy and data deletion page." },
      { on: 2, mark: "pub", say: "Then press Publish." }] },

  { id: "test", ch: 4, path: both, title: "Send a test message", where: "WhatsApp → Connection", steps: ["From <b>another phone</b>, send a WhatsApp message to your number.", "Within a moment, the step turns <b>green</b>."], note: "Nothing arrives? Press Check connection on the same page. It says what to fix.",
    beats: [
      { on: 0, v: shot("waiting-msg"), mark: "wait", say: "Time to test it. Take another phone, and send your number a WhatsApp message." },
      { on: 1, v: shot("arrived"), mark: "ok", say: "When it arrives, this step turns green. If it doesn't, press Check connection on the same page. It tells you what to fix." }] },

  { id: "teach", ch: 5, path: both, title: "Teach the AI your business", where: "Knowledge", steps: ["Start from an outline, like <b>Prices</b> or <b>Opening hours</b>.", "Replace the blanks with <b>your real facts</b>.", "Press <b>Save</b>, then do the next one."], note: "Add your address, booking rules, refunds, and the questions people ask most.",
    beats: [
      { on: 0, v: shot("knowledge"), mark: "title", say: "Now teach the AI about your business. Open Knowledge, and start from an outline, like Prices, or Opening hours." },
      { on: 1, v: shot("knowledge"), mark: "body", say: "Fill in your real facts. The AI answers from what you write here, so keep it short and correct." },
      { on: 2, v: shot("knowledge"), mark: "save", say: "Press Save, and do the same for your hours, address, and booking rules." }] },

  { id: "replies", ch: 5, path: both, title: "Switch on AI replies", where: "WhatsApp", steps: ["Open <b>WhatsApp</b> in the menu.", "Switch on <b>AI replies</b>. You can switch it off at any time."], note: "AI included: this works once we have approved your account.",
    beats: [
      { on: 0, v: shot("replies"), say: "Nothing is answered automatically until you say so. Open WhatsApp in the menu." },
      { on: 1, v: shot("replies"), mark: "ai", say: "And switch on AI replies. You can switch it off again at any time." }] },

  { id: "inbox", ch: 5, path: both, title: "Try it like a customer", where: "Inbox", steps: ["Ask a <b>price</b>, your <b>opening hours</b>, and something it cannot know.", "Then write: <b>“Can I talk to a person?”</b>", "Press <b>Take over</b>. The AI stays quiet while you answer."],
    beats: [
      { on: 0, v: shot("inbox", [0, 60, 1096, 784]), say: "Before you share the number, test it like a customer. Ask a price, your opening hours, and something it cannot know." },
      { on: 1, v: shot("inbox", [325, 145, 486, 533]), say: "Also ask to talk to a person. Every chat is in your Inbox." },
      { on: 2, v: shot("inbox", [325, 145, 486, 533]), mark: "take", say: "Press Take over to answer yourself. The AI stays quiet in that chat until you hand it back." }] },

  { id: "before", ch: 5, path: both, title: "Before real customers write to you", kind: "wide",
    html: `<div class="list">${[["Your own number is connected", "Not Meta's test number.", "a"], ["The access token is permanent", "A temporary one stops within about a day.", "b"], ["Your Meta app is published", "", "c"], ["Your WhatsApp account has a payment method", "", "d"], ["Billing is on at your AI provider", "Only for Do it yourself.", "e"]].map(([a, b, m]) => `<div data-m="${m}"><i>✓</i><p><b>${a}</b>${b ? `<span>${b}</span>` : ""}</p></div>`).join("")}</div>`,
    beats: [
      { mark: "a,b", say: "One last check before real customers write to you. Your own number is connected, not Meta's test number. And the access token is a permanent one." },
      { mark: "c,d,e", say: "Your Meta app is published, and has a payment method. For Do it yourself, billing is also on at your AI provider." }] },

  { id: "fix", ch: 5, path: both, title: "If something is not working", kind: "wide",
    html: `<div class="fix">${[["Find numbers shows nothing", "Give your system user access to that WhatsApp account. Check that you used the account ID.", "a"], ["Meta refuses the callback URL", "Make a new verify token, and paste that one into Meta.", "b"], ["Messages do not arrive", "Publish the Meta app, and check that the messages field is on.", "c"], ["It worked, then stopped", "Press Check connection. An expired token is the usual cause.", "d"], ["The AI is silent", "Check that AI replies are on, and nobody has taken over the chat.", "e"], ["The code never comes", "Ask for a call instead of an SMS.", "f"]].map(([a, b, m]) => `<section data-m="${m}"><h3>${a}</h3><p>${b}</p></section>`).join("")}</div>`,
    beats: [
      { mark: "a,b,c", say: "If something is not working, these are the usual causes. Pause here if you need to." },
      { mark: "d,e,f", say: "And Check connection, on the WhatsApp page, names the part that is broken." }] },

  { id: "end", kind: "cover", title: "You're live.", sub: "Read the chats every day for the first week, and correct your knowledge. The setup guide is always in the Help menu.",
    beats: [{ say: "And that's it. You're live! Read the chats every day in the first week, and correct your knowledge as you go. If you get stuck, message us. We're happy to help." }] },
];

