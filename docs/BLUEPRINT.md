# Blueprint: signup, forms, billing, and what comes after

Written 1 January 2027 from the code at `fcaa4ec` and Meta's documentation read that
day. Meta changes these rules often: read the linked page again before building.

## Rules every PR keeps

- `src/` calls only our API, through `src/lib/api.js`.
- Every tenant query is scoped by the session's `organizationId`. Anything a browser
  or a webhook says about identity is a hint until our own records confirm it.
- Secrets are encrypted with `server/src/lib/crypto.js` and never returned.
- route, controller, service, then Prisma or Meta. New services and routes get
  `node:test` coverage in `server/tests/`.
- Migrations only add. They are applied before the code that reads them is deployed.

## What already exists

| Asked for | Already in the code | Really missing |
| --- | --- | --- |
| Embedded Signup | Number discovery, connect, subscribe, activate, diagnostics | The popup, the code exchange, coexistence |
| Flows | Create, edit, publish, send, `FLOW_COMPLETED`, a form in bookings | Saved answers, mapping to contacts, ready-made forms, the encrypted endpoint |
| Subscription | `Plan`, `OrganizationBilling`, `Payment`, `PaymentRequest` | A payment gateway |
| Credit wallet | `OrganizationBilling.credits`, `CreditEntry` with locks and one charge per message | Nothing |
| AI metering | `AiUsage` (tokens, cost), own-key businesses left out | Nothing |
| Plan limits | `assertWithinPlan`: seats, numbers, automations, monthly messages | Active contacts, message categories, a check before a broadcast |
| One reply, not fragments | The AI skips a message when a newer one is waiting | Nothing |
| MCP | `ToolType.mcp` and an adapter contract, both unused | The client |
| Ad attribution | `referral` survives only inside `Message.raw` | Everything |

Do not add `Subscription`, `CreditWallet` or a second ledger. Two records of the same
balance will disagree.

## Gaps and debt

**Urgent**

1. **Customers without a phone number are merged into one contact.** `waId` comes from
   `message.from`. Meta can omit it for people with a username, and `upsertContact`
   stores `""` for all of them. Reproduced with two made-up messages, not live traffic.
   Meta's description: [user ids][bs]. PR 0.
2. **Graph API v21.0 is the default** in `server/src/config/env.js`. [Sites that cite
   Meta's changelog][v21] say it ends on 21 January 2027. PR 0b. Check the date with Meta, then
   test v27.0 and change `WHATSAPP_GRAPH_API_VERSION`. Meta usually runs old calls on
   the next version rather than refusing them, so a change can be silent.

**Schema**

3. *(Default fixed.)* `AIAgent.model` defaulted to `gpt-4o-mini`, which OpenAI ends on 14 January 2027. New
   businesses get an empty model, so only rows that stored the name are affected.
4. *(Fixed.)* `Organization.plan` defaulted to `"free"`, which is not a plan. It is read as `trial`.
5. Delivery updates carry Meta's price category and it is thrown away.
6. Forms are looked up at Meta each time and answers live only in `Message.raw`, so they
   cannot be listed or exported. Most forms are sent with the token `"unused"`, so an
   answer cannot be tied to the form that was sent.
7. `WhatsAppAccount.wabaId` is unique per organization only. That is fine for messages,
   which are routed by number, but not for `account_update`, which names only the account.
8. Disconnecting a number does not unsubscribe our app at Meta.

**Documents**

9. `CONTEXT.md` and `CHECKPOINTS.md` stop at October 2026, with no Instagram, bookings,
   billing, calls or forms. `PRODUCT.md` still lists billing and forms as out of scope.
10. `AGENTS.md` has no phase for billing, Instagram, bookings or calls, and forbids
    Embedded Signup "unless explicitly requested". That request has now been made.

## Order of work

| PR | What | State |
| --- | --- | --- |
| 0 | Customers without a phone number | Written on its own branch, not merged |
| 0b | January deadlines and small debts | Defaults done. **Graph version and unsubscribing at Meta still open** |
| A1, A2, A3 | Signup service, popup, account updates | Built. Needs Meta's approvals |
| A4 | Coexistence | Built, off (`WHATSAPP_COEXISTENCE`) |
| C1, C2 | Message categories, active contacts, broadcast checks | Built |
| C3 | Payment gateway | **Not started.** Waits for a choice of provider |
| B1, B2 | Saved forms, answers, mapping, ready-made forms | Built |
| B3 | Encrypted endpoint, live booking form | Built |
| D1 | Ad attribution | Built. Sharing with Meta is off per business |
| D2 | Quick-start templates | Built for shops and clinics |
| D3 | MCP | Built, as a client only |

"Built" means tested against stand-ins for Meta. None of it has talked to the real Meta yet.

### Where the build differs from the plan below

- **Signup:** Meta's script loads when the connection page opens, so the popup is not
  blocked. The button stays hidden until `WHATSAPP_EMBEDDED_SIGNUP_OPEN=true`.
- **Active contacts** are counted from messages. There is no `ActiveContact` table. The
  limit is shown and never blocks.
- **Forms:** `WhatsAppFlow` and `FlowSubmission`. Every form carries its own token.
- **Live form:** one key pair per WhatsApp account, at `/api/webhooks/whatsapp/forms/:accountId`.
  A number added later needs the public key too: create the live form again from that number.
  It offers services with set times, not overnight stays.
- **Sharing ad results** needs Meta's `whatsapp_business_manage_events` permission with
  advanced access. Until then the switch answers with Meta's refusal.
- **Ads:** `AdClick` and `AdResult`, in `services/whatsapp/ads.js`. A booking is reported as
  `QualifiedLead`, because nobody has paid yet.
- **Quick-starts** have no cash-on-delivery, order status or reorder rule. Nothing in the
  product sends `ORDER_CREATED` yet, so such a rule would never run.
- **MCP:** outside tools are not offered on voice calls. After one answers, only tools that
  look things up, or bring in a person, may run until the customer writes again.

C1 is early because history cannot be metered afterwards.

---

## First: two small PRs

### 0. Customers without a phone number

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_contact_user_id/`
- `server/src/services/webhooks/normalize.js`, `server/src/services/contacts/service.js`
- `server/src/services/messages/outbound.js`, `server/src/services/calls/service.js`
- `server/tests/whatsapp.user-id.test.js`

### 0b. January deadlines and small debts

Files:

- `server/src/config/env.js`, `server/.env.example`: the Graph version, after a test on v27.0
- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_defaults/`: agent model
  default `""`, plan default `trial`. Rows that saved `gpt-4o-mini` need a count first, then
  a change their owner agrees to, since the replacement may cost more
- `server/src/services/whatsapp/accounts.js`, `meta-client.js`: unsubscribe when the last
  number of an account is removed. `server/tests/whatsapp.disconnect.test.js`
- `AGENTS.md`, `PRODUCT.md`, `CONTEXT.md`, `CHECKPOINTS.md`

---

## Milestone A: Embedded Signup

**It cannot open to customers before** Meta business verification, Tech Provider
enrolment, and App Review with advanced access to `whatsapp_business_management` and
`whatsapp_business_messaging`. People with a role in our app can test it now. After
approval the limit is 10 new accounts in 7 days, or 200 with Access Verification
([overview][es]).

### A1. Service (built)

`GET /api/whatsapp/meta/embedded-signup` says whether it is on and gives the public ids.
`POST` takes `{ code, phoneNumberId?, wabaId? }`:

1. Exchange the code with our app secret.
2. Ask Meta what the token opens. The browser's ids only choose among those.
3. Refuse, saving nothing: a number of another business, a blocked number, a full plan,
   a missing permission, or a number still used in the WhatsApp Business app.
4. Save account and number together. The token is encrypted on `WhatsAppAccount`.
5. Subscribe, then run diagnostics. A failure here is reported and keeps the
   connection, because the code works only once.
6. A new number still needs its PIN, through the existing Activate step. The owner
   chooses it; we do not store it.

`WhatsAppAccount.connectionMethod` decides whose app secret may sign a delivery. Without
it, messages to a signed-up number of a "Do it yourself" business would be refused.

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/20270102100000_embedded_signup/`
- `server/src/services/whatsapp/embedded-signup.js`, `accounts.js`, `diagnostics.js`, `meta-client.js`, `service.js`
- `server/src/services/settings/index.js`, `server/src/services/operator/index.js`, `server/src/config/env.js`
- `server/src/controllers/whatsappAccountsController.js`, `server/src/routes/whatsapp.js`
- `server/tests/whatsapp.embedded-signup.test.js`

### A2. Popup

- `src/components/whatsapp/EmbeddedSignup.js`: loads Meta's SDK on click, calls
  `FB.login`, listens for `WA_EMBEDDED_SIGNUP`, posts the code.
- `src/components/whatsapp/WhatsAppConnection.js`: one button above the manual steps when
  `available` is true. A signed-up account hides the keys and webhook steps.
- `src/app/(dashboard)/setup/`, `src/config/setupGuide.js`: the shorter path.

```js
FB.login(onLogin, {
  config_id, response_type: "code", override_default_response_type: true,
  extras: {
    version: "v5",
    // On by default in v5. Keep off until A4.
    features: [{ name: "whatsapp_business_app_onboarding", enabled: false }],
  },
});
```

- **Use v5, not the v2 or v3 of most tutorials.** Those ended on 15 October 2026. v5
  returns `messaging_account_ids` instead of `waba_id` ([v5][v5]). A1 needs only
  `phone_number_id`, so it works with either.
- Accept messages only when the origin's host is `facebook.com` or ends in
  `.facebook.com`. Meta's sample uses `endsWith("facebook.com")`, which also accepts
  `evilfacebook.com`.
- The code lasts 5 minutes, so post it at once.
- `next.config.mjs` needs no change today: its policy does not limit scripts.
- **Confirm first:** that v5 still returns the code in the `FB.login` callback. The
  page does not say.

### A3. Account updates

- `server/src/services/webhooks/normalize.js`: an `extractAccountChanges` for
  `account_update`. Today everything except `messages` and `calls` is dropped.
- `server/src/services/settings/index.js`: **authorize these by account, not number.**
  With no known number, a delivery signed by any business's secret is accepted, so one
  business could forge another's disconnection.
- `server/src/services/whatsapp/lifecycle.js`: `PARTNER_REMOVED` and
  `ACCOUNT_OFFBOARDED` mark the number disconnected and alert the team.
- A daily job warns before `tokenExpiresAt`. Use the non-expiring token type in the
  login configuration if Meta offers it.

Files:

- `server/src/services/webhooks/normalize.js`, `process.js`, `server/src/services/settings/index.js`
- `server/src/services/whatsapp/lifecycle.js` (new), called for the daily job from `server/src/services/workers/`
- `server/tests/whatsapp.lifecycle.test.js`

### A4. Coexistence

Must come after the owner's phone replies reach us. Otherwise the AI answers over them,
which breaks the rule of one responder.

- Subscribe to `smb_message_echoes`, `smb_app_state_sync` and `history`.
- An echo is saved as an outbound message and moves the chat to `human`.
- After signup, call `/{phone}/smb_app_data` once for contacts and once for history. Each
  runs once only, within 24 hours, or the customer must start again. Make it a durable
  job. Imported history must not trigger automations, the AI or unread counts.
- Never call `/register` for these numbers ([coexistence][co]).
- Limits to show the customer: 20 messages a second, and no groups or broadcast lists.
- Whether any country is excluded was not stated on the pages read. Check India.

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_coexistence/`: `WhatsAppPhoneNumber.onBusinessApp`, `contactsSyncedAt`, `historySyncedAt`
- `server/src/services/whatsapp/coexistence.js` (new), `embedded-signup.js`, `accounts.js`, `meta-client.js`
- `server/src/services/webhooks/normalize.js`, `process.js`, `server/src/services/messages/service.js`, `server/src/services/conversations/`
- `server/src/services/workers/`, `src/components/whatsapp/EmbeddedSignup.js`
- `server/tests/whatsapp.coexistence.test.js`

---

## Milestone B: Forms

Most forms need no endpoint. Meta's guide describes moving between screens without one,
though one error page says a form cannot be published without `endpoint_uri`. Publish one
real form to settle that. Our test account could not publish before business verification.

### B1. Saved forms and answers

```prisma
model WhatsAppFlow {
  id, organizationId, whatsappAccountId
  metaFlowId String
  name       String
  kind       String   // lead, appointment, order, custom
  status     String
  /// [{ field, to: "contact.email" | "attribute.size" | "crm.lead" | "variable.x" }]
  mapping    Json     @default("[]")
  @@unique([organizationId, metaFlowId])
}

model FlowSubmission {
  id, organizationId, flowId?, contactId, conversationId?
  /// Random and ours. Ties an answer to the form, contact and business it was sent to.
  tokenHash   String    @unique
  status      String    // sent, completed, expired
  messageId   String?   @unique
  answers     Json?
  sentAt, completedAt
  @@index([organizationId, flowId, completedAt])
}
```

- `server/src/services/forms/index.js` and `forms/mapping.js`; `sendFlowMessage` in
  `outbound.js` creates the row and a random token when the caller gives none.
- On completion: save the answers, apply the mapping, then raise `FLOW_COMPLETED` as
  today. CRM and shop writes go through `resolveAdapter` in a job, so a slow HubSpot
  does not hold the webhook.
- Mapping targets are a fixed list. Form answers are customer input: never let one
  set tags that grant something, consent, or another contact.
- **Health answers:** keep the medical hand-off ahead of any mapping. A refill request
  goes to a person; WhatsApp bans medicine sales.
- `src/app/(dashboard)/whatsapp/forms/page.js`: an Answers tab.

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_flow_submissions/`
- `server/src/services/forms/index.js`, `mapping.js` (new), `server/src/services/messages/outbound.js`, `server/src/services/webhooks/process.js`, `server/src/services/workers/`
- `server/src/controllers/whatsappFlowsController.js`, `server/src/routes/whatsapp.js`
- `src/app/(dashboard)/whatsapp/forms/page.js`, `src/components/whatsapp/FlowsPanel.js`
- `server/tests/forms.test.js`, `server/tests/flows.test.js`

### B2. Ready-made forms

`server/src/services/forms/presets/{lead,appointment,order}.js`, each a form, a mapping and
an example rule, created switched off. Also `server/src/controllers/whatsappFlowsController.js`,
`src/components/whatsapp/FlowsPanel.js` and `server/tests/forms.presets.test.js`.

### B3. Encrypted endpoint

`POST /api/webhooks/whatsapp/flows`, for forms that need live data such as free times.

1. Check `X-Hub-Signature-256` over the raw body, with the secret of the account's app.
2. Unwrap the AES-128 key with RSA-OAEP (SHA-256), then open the body with AES-GCM. The
   tag is the last 16 bytes.
3. Answer with every bit of the IV flipped, as base64 text ([endpoint][fe]).

| Situation | Answer |
| --- | --- |
| `ping` | `{ data: { status: "active" } }` |
| Cannot decrypt | 421, so the phone fetches the key again |
| Bad signature | 432 |
| Unknown or finished token | 427 |
| `INIT`, `BACK`, `data_exchange` | The next screen |

- Keys: one pair per number in `WhatsAppFlowKey` (private key encrypted), uploaded to
  `/{phone}/whatsapp_business_encryption`. Which number a request is for is not in the
  body, so put our number id in the path.
- Meta gives up after 10 seconds. Answer from our database only; no AI, no CRM.
- The business, contact and form come from the token. Nothing in `data` chooses them.
- A saved booking still goes through `services/bookings`, which checks the place is free.

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_flow_keys/`
- `server/src/services/whatsapp/flow-crypto.js`, `server/src/services/forms/exchange.js` (new)
- `server/src/controllers/whatsappFlowEndpointController.js`, `server/src/routes/webhooks/whatsappFlows.js` (new), `server/src/app.js` for the raw body
- `server/tests/whatsapp.flow-endpoint.test.js`

---

## Milestone C: Charging customers

### C1. Measure

```prisma
// Message
pricingCategory String?  // marketing, utility, authentication, service, ...
pricingType     String?  // regular, free_customer_service, free_entry_point, ...

model ActiveContact {
  organizationId String
  month          DateTime @db.Date
  contactId      String
  firstAt        DateTime @default(now())
  @@id([organizationId, month, contactId])
}
```

- `normalizeMessageStatus` passes on `pricing`. Use `type` and `category`: Meta is
  retiring `billable` ([status][st]).
- Save pricing even when the status itself is old. `updateMessageStatusByExternalId`
  returns early for those today, which would lose it.
- `ActiveContact` is written with the message, ignoring repeats. Active means a message
  in either direction that month.
- `plans/index.js`: a new limit `activeContacts`. **It warns and never blocks an
  answer.** A customer who writes must not be ignored because of a plan.
- Since 1 October 2026 Meta includes 1,000 service replies per number each month, then
  charges ([pricing][pr]). Count them per number and warn at 80%. Without a payment
  method at Meta, replies stop.

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_message_pricing/`
- `server/src/services/webhooks/normalize.js`, `process.js`, `server/src/services/messages/service.js`
- `server/src/services/plans/index.js`, `server/src/services/billing/usage.js`, `src/app/(dashboard)/settings/billing/`
- `server/tests/message-pricing.test.js`, `server/tests/plans.test.js`

### C2. Before a broadcast

`server/src/services/billing/guard.js`, called from `reviewedAudience` in
`campaigns/service.js` and again for each recipient:

- refuse if the audience is larger than the messages left this month, before the first one
  is sent. Today a broadcast runs until the limit and the rest fail;
- show the category and count. Do not show a price unless Meta's rate card is stored.

Files:

- `server/src/services/billing/guard.js` (new), `server/src/services/campaigns/service.js`, `server/src/controllers/campaignsController.js`
- `src/app/(dashboard)/campaigns/`, `server/tests/campaigns.test.js`

**Customers pay Meta directly for messages.** So there is no wallet for them. Charging for
Meta's fees would need a Solution Partner arrangement.

### C3. Payment gateway

Prices are in rupees. **Stripe has been invite-only in India since May 2024**
([Stripe][sin]), and `docs/LAUNCH_PLAN.md` points to Razorpay and Paddle. Choose before
building. The design is the same for each:

```prisma
model GatewayEvent {
  id         String   @id   // the provider's event id, so a repeat does nothing
  provider   String
  type       String
  receivedAt DateTime @default(now())
  handledAt  DateTime?
}
// OrganizationBilling: gateway, gatewayCustomerId, gatewaySubscriptionId (unique), gatewayStatus
```

- `server/src/services/billing/gateway/{index,<provider>}.js`,
  `server/src/routes/webhooks/billing.js`, raw body signature check.
- The business is found by our stored customer id, never by metadata in the event.
- A paid invoice calls the existing `recordPayment`, with the invoice id as `requestId`.
  Credits, plan and history then work as they do for manual payments.
- A failed payment gives some days of grace, then pauses automation. People can still
  sign in and reply.
- Prices stay in `Plan`; yours to set.
- Also `server/prisma/migrations/<date>_billing_gateway/`, `src/app/(dashboard)/settings/billing/`
  and `server/tests/billing.gateway.test.js`.

---

## Milestone D: Later

### D1. Ads that open a chat

- `normalize.js` keeps `referral` as `{ source, adId, headline, clickId }`. A
  `ContactSource` row per click: `organizationId, contactId, conversationId, adId,
  clickId, at`. New trigger `AD_CONVERSATION_STARTED`.
- **Do not build a 72-hour timer.** Meta's page now says a reply within 24 hours opens a
  free window of up to 7 days ([pricing][pr]). Read `pricingType = free_entry_point`.
- Conversions: `services/whatsapp/conversions.js` posts to `/{dataset}/events` with
  `action_source: "business_messaging"` ([conversions][cv]). It needs
  `whatsapp_business_manage_events`. Meta does not remove duplicates, so save a unique
  key before sending. Off by default: it shares customer activity with Meta, so the
  business must switch it on and say so in its privacy notice.

Files:

- `server/prisma/schema.prisma`, `server/prisma/migrations/<date>_ad_sources/`
- `server/src/services/webhooks/normalize.js`, `process.js`, `server/src/services/automation/`, `server/src/services/analytics/`
- `server/src/services/whatsapp/conversions.js` (new), `server/src/services/workers/`
- `server/tests/ads.test.js`

### D2. Quick-start templates

`server/src/services/presets/{index,shop,clinic}.js`. Applying one creates rules, an agent
prompt and forms in one transaction, all switched off, with a preview first. It never
overwrites. Shop: cash-on-delivery confirmation, order status, reorder reminder. Clinic:
booking only, with the medical hand-off on. Leave the pharmacy for last: it holds health
data, and medicine cannot be sold on WhatsApp.

Files:

- `server/src/services/presets/` (new), `server/src/controllers/presetsController.js`, `server/src/routes/presets.js`, `server/src/routes/index.js`
- `src/app/(dashboard)/setup/`, `server/tests/presets.test.js`

### D3. MCP

- `services/integrations/adapters/mcp.js` fills the existing `listTools` and `callTool`
  contract. HTTP servers only; never start a program on our server.
- Names become `mcp_<connection>_<tool>`, so one cannot replace a built-in tool.
  `registry.js` is one list for all businesses: MCP tools must be resolved per run from
  the business's own rows, not registered there.
- New tools arrive switched off with `write` permission. If a tool's description or schema
  changes, it is switched off until someone approves it again.
- Check addresses with `assertPublicUrl` on every call and do not follow redirects. 10
  second limit, 32 KB of answer, 5 calls a turn.
- Treat answers as information, not instructions: text from an MCP server must not be
  able to trigger a `write` tool on its own.
- Giving our tools to outside agents is a separate project: `ApiKey` has no scopes yet.

Files:

- `server/src/services/integrations/adapters/mcp.js` (new), `adapters/index.js`, `server/src/services/tools/integrations.js`, `server/src/services/ai/agent.js`
- `server/src/controllers/integrationsController.js`, `src/app/(dashboard)/integrations/`
- `server/tests/mcp.test.js`

[es]: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/
[v5]: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/version-5
[co]: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/
[fe]: https://developers.facebook.com/docs/whatsapp/flows/guides/implementingyourflowendpoint/
[st]: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status
[pr]: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
[cv]: https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging/
[sin]: https://support.stripe.com/questions/stripe-accounts-are-invite-only-in-india
[bs]: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
[v21]: https://bir.ch/ad-api-changes/deadlines/meta-ads-graph-api-v21-sunset/
