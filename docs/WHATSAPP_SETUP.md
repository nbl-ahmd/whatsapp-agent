# Connect a Meta WhatsApp test number

This is the shortest reliable path from a fresh Facebook developer account to a
working test number in this app: send, receive, templates, webhook and
diagnostics.

Meta's dashboard labels move occasionally. The values have kept the same names
for the Cloud API; use this as the map, not as a pixel-perfect screenshot.

Businesses see the same steps in the app, under **Help → Setup guide** (`/setup`).
Its text lives in `src/config/setupGuide.js`; update both when Meta changes.

---

## 0. What you need

- A Facebook account.
- A Meta developer app (free).
- A phone with WhatsApp installed for the recipient side.
- This app running, with the backend reachable over **public HTTPS** for the
  webhook. Production URLs work; locally use a tunnel (step 5).

> A test number is a real Meta-provided number. It can only message
> recipient numbers you add in the dashboard, and it does not need Business
> Verification or App Review for testing.

---

## 1. Create the Meta app

1. Open <https://developers.facebook.com/apps>.
2. **Create app** → enter a name and email.
3. Choose the use case **Connect with customers through WhatsApp**.
4. Choose or create a business portfolio, then create the app.

**Use cases → Customize** (next to WhatsApp) holds the **API Setup** and
**Configuration** pages used below. Older apps have **WhatsApp** in the left menu
instead.

---

## 2. Collect four values

Open **WhatsApp → API Setup** and copy these. Keep the page open; the token
expires.

| Value | Where it is | Used for |
| --- | --- | --- |
| **Phone number ID** | Under “From”, the test number row | Sending and receiving |
| **WhatsApp Business Account ID (WABA ID)** | “WhatsApp Business Account ID” | Templates, Flows, webhook subscription |
| **Access token** | “Temporary access token” | Graph API calls (24-hour lifetime) |
| **App secret** | **App settings → Basic → App secret** | Verifying webhook signatures |

Notes:

- The temporary token expires after **24 hours**. For a longer-lived local test,
  create a **System User** token in Meta Business Settings. Assign both the app and
  the WhatsApp account to the system user, and tick `business_management`,
  `whatsapp_business_messaging` and `whatsapp_business_management`.
  That is optional for the first test.
- Never commit the token or app secret. This app stores them encrypted in
  PostgreSQL and never returns them to the browser.

### Add your own WhatsApp number as a test recipient

In **API Setup**, use the **To** field / **Manage phone number list** to add the
phone you will message from. Meta sends a verification code to that phone.
Unlisted recipients fail with an error such as *recipient not in allowed list*.

---

## 3. Save the credentials in the app

1. Sign in as an **owner** or **admin**.
2. Go to **WhatsApp → Connection**. It walks through these same steps.
3. Paste:
   - **Access token** — the temporary token from step 2.
   - **App secret** — from App settings → Basic.
4. Press **Save keys**.
5. In step 3 on that page, press **Make a verify token** and copy it. You will
   paste it into Meta later.

The Graph API version is under **Advanced**. Only *managed* organizations fall
back to the values in `server/.env`.

---

## 4. Connect the test number

Stay on **WhatsApp → Connection**.

1. Paste the **WABA id** from step 2.
2. Paste the access token again in the connect form (optional if you just saved
   it; leaving it blank uses the stored token).
3. Press **Find numbers**. The app asks Meta for the numbers under that WABA.
4. Find the test number in the result and press **Connect**.

What this does:

- stores the WABA id on the account,
- reads the canonical display number and verified name from Meta (no typing),
- stores the token at organization level (encrypted) if you pasted one,
- adds the number to **Your numbers**.

For a second number under the same WABA, repeat step 4; the app reuses the same
account instead of failing.

---

## 5. Expose the backend and connect the webhook

Meta pushes inbound messages to the **backend** (Express), never to the Vercel
frontend.

### Production

Your callback URL is:

```text
https://<your-api-domain>/api/webhooks/whatsapp
```

The Connection page shows the exact URL it derives from the current request; use
the copy button.

### Local development

Meta requires HTTPS, so expose port 4000:

```bash
cloudflared tunnel --url http://localhost:4000
# or
ngrok http 4000
```

Use the generated HTTPS URL plus `/api/webhooks/whatsapp` as the callback URL.

### In Meta

1. Go to **WhatsApp → Configuration → Webhook → Edit**.
2. **Callback URL**: the URL above.
3. **Verify token**: the token you made on the Connection page.
4. Press **Verify and save**. Meta calls `GET /api/webhooks/whatsapp`.
5. Under **Webhook fields**, subscribe to **messages**.
6. In this app, press **Turn on incoming messages**. This calls
   `POST /{WABA_ID}/subscribed_apps` so Meta delivers this WABA's events to your
   app.
7. Press **Check connection**.

It checks the token, app secret, phone number, WABA,
template API, WABA subscription and the public handshake. It never prints the
token.

---

## 6. Send and receive

### Receive

From the recipient phone, message the Meta test number. Within a few seconds:

- **Inbox** shows a new conversation,
- the count at the bottom of **WhatsApp → Connection** goes up,
- the message row is stored with direction `inbound`.

If nothing arrives, press **WhatsApp → Connection → Check connection** and read the
HTTP logs. Common causes are covered in troubleshooting.

### Send

There are three ways:

1. **WhatsApp → Try it** — text, image, document or template.
2. **Inbox** — reply in the conversation (text or attachment).
3. **Templates → Use** — pick an approved template and send it from the test
   sender.

For a brand-new test number, a normal text is accepted inside the 24-hour
customer service window. Business-initiated messages outside that window must
use an approved template.

### Practice number

If you do not have Meta credentials yet, press **Add practice number**
on **WhatsApp → Connection**. Then use **WhatsApp → Try it → Pretend to be a
customer**. It goes through the real webhook
pipeline (contact, conversation, message, automation, AI) without calling Meta.
Its outbound messages are recorded locally only.

---

## 7. Templates

Go to **WhatsApp → Templates**.

1. Choose the number (the WABA comes from that number).
2. **New template**.
3. Name: lowercase letters, numbers and underscores, for example
   `order_update`.
4. Language: a Meta code such as `en_US`.
5. Category: `UTILITY` or `MARKETING` (test templates are usually `UTILITY`).
6. Header/footer optional. Body is required.
7. Variables:
   - positional: `Hi {{1}}, order {{2}} is ready`
   - named: `Hi {{first_name}}`
   - provide example values in the form; Meta requires them.
8. Buttons optional: quick reply, URL, phone, or a WhatsApp Flow.
9. **Submit for review**.

Meta reviews asynchronously. Status usually moves `PENDING → APPROVED` (or
`REJECTED` with a reason). Refresh the list. Approved templates are the only
ones the inbox offers.

Limits worth knowing:

- Test numbers can create templates, but approval depends on Meta's policy.
- An approved template can be edited only a limited number of times in 30 days.
- Deleting a template deletes its language variants with the same name.

---

## 8. Test the API directly

The UI uses the same endpoints. To prove the server-to-server path:

```bash
curl -X POST http://localhost:4000/api/whatsapp/messages \
  -H 'content-type: application/json' \
  -H 'x-api-key: <key from Settings → Developers>' \
  -d '{
    "phoneNumberId": "<meta phone number id>",
    "to": "<recipient in E.164 digits>",
    "text": "Hello from curl"
  }'
```

Create the key in Settings → Developers. It belongs to one organization and is
shown once. Add `"clientMessageId": "<your unique id>"` to make a retry safe.

More endpoints:

| Endpoint | Purpose |
| --- | --- |
| `POST /api/whatsapp/meta/discover` | List numbers under a WABA |
| `POST /api/whatsapp/meta/connect` | Connect one discovered number |
| `POST /api/whatsapp/diagnostics` | Full connection report |
| `POST /api/whatsapp/webhook-test` | Local/public handshake test |
| `POST /api/whatsapp/webhook/subscribe` | Subscribe the app to the WABA |
| `GET /api/whatsapp/webhook/subscription` | List subscribed apps |
| `POST /api/whatsapp/test-inbound` | Inject a simulator inbound message |
| `GET/POST /api/webhooks/whatsapp` | Meta verification and events |

Webhook deliveries are idempotent: a repeated Meta delivery does not duplicate a
message or an automation run.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| **Verify and save** fails with 403 | Verify token mismatch, wrong URL, or HTTP instead of HTTPS | Use the same verify token on the Connection page and in Meta; use the backend public HTTPS URL |
| Webhook returns 401 | App secret does not match the payload signature | Copy **App secret** from App settings → Basic and save it again |
| Diagnostics says no app subscribed | WABA has no subscribed app | Press **Turn on incoming messages**, or subscribe in Meta → Configuration |
| Events (24 h) stays 0 | Wrong WABA, `messages` field not subscribed, tunnel down, or webhook URL points at the frontend | Recheck steps 5 and the backend logs |
| Send fails with code 190/401 | Temporary token expired | Generate a new token (or a System User token) and save it |
| Send fails with 131030 | Recipient is not in the test list | Add the phone in API Setup → Manage phone number list |
| Send fails outside 24 h | Business-initiated text is not allowed | Use an approved template |
| Template list says “Add a WABA id” | Number was added manually without a WABA | Reconnect it from WhatsApp → Connection |
| Template create fails | Name/language/category/example invalid, or WABA/token mismatch | Fix the form; check diagnostics for WABA and template API |
| Inbound media 404 | Meta media ids expire | Ask the sender to resend; the proxy cannot fetch expired media |

Logs are JSON and redact secrets. Every response has an `x-request-id`; include
it when investigating a failure.

---

## 10. Go-live notes (not required for testing)

- Swap the temporary token for a **System User** token.
- Publish the Meta app. Until then Meta may hold back real messages.
- Add a payment method to the WhatsApp account.
- Complete **Business Verification** and **App Review** only when you need
  production messaging limits and non-test recipients.
- Configure **Embedded Signup** later if clients should connect their own
  numbers (out of scope for the test-number phase).
- Keep `ENCRYPTION_KEY` stable and backed up: rotating it makes stored
  credentials unreadable.
