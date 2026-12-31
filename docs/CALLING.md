# Voice calls answered by the AI

A customer taps the call button in WhatsApp and the business's AI agent answers, using the same prompt, knowledge, tools and medical hand-off as in chat. Only calls the customer starts are handled.

**Status: a prototype, off by default.** It passes a simulated call on one machine. It has not taken a call from Meta or spoken through the real Gemini service. Prices and Meta's rules below were read on 27 December 2026. Brought up to date with the live app on 31 December 2026.

## Recommendation

Run our own small WebRTC service (`media/`) on an always-on server, connected to Gemini Live.

| | Our WebRTC service | LiveKit's WhatsApp connector | SIP provider |
|---|---|---|---|
| Number stays in our Meta app | Yes | Yes | ElevenLabs and Telnyx: only through their own sign-up. Twilio: the number becomes a Twilio sender |
| Fixed cost a month | About $6 | $50 (Ship plan) | $0 to $22 to start |
| Cost a minute | Gemini only | $0.004 plus Gemini | ElevenLabs $0.08 plus its language model. Telnyx does not publish a WhatsApp rate |
| Our agent, tools and medical check | Reused as they are | Reused, but rewritten as a LiveKit agent | Rebuilt inside the provider, or a separate audio bridge |
| Main drawback | We run it | Monthly price | With SIP on, Meta's call endpoints stop working for that number, and the Meta app must be Live. ElevenLabs' SIP page does not list Opus, WhatsApp's default sound format |

Move to LiveKit if call volume grows past what one server should carry, or if running it becomes a burden.

### Where it can run

- **Render cannot receive UDP from the internet**; it forwards only web traffic. That may not matter. In Meta's sample, its offer is `ice-lite` with a public address and the sample answer lists no address, so our side sends the first packet and the replies come back the same way. The simulated call connects like this, with our addresses removed.
- Render's docs do not say whether **outbound** UDP is allowed. Test it (step 2) before choosing Render for the media service.
- **The API must not sleep.** A free Render instance sleeps after 15 minutes and takes about a minute to wake, while Meta gives us 30 to 60 seconds to accept.
- A 1 GB DigitalOcean server in Bangalore is close to the callers and has no UDP limits. Fly.io also works, but Meta's packets must be able to return, and inbound UDP there needs a $2 IPv4 address.

## Monthly cost

| | |
|---|---|
| Media server, 1 GB, DigitalOcean Bangalore | $6 |
| API on Render without sleeping, if it is still on the free plan | $7 |
| WhatsApp, calls the customer starts | Free |
| Gemini Live, per minute of call | About $0.01 to $0.06 |

So about **$13 a month plus $1 to $6 for every 100 minutes**.

Gemini charges $0.005 a minute for listening and $0.018 a minute for speaking, about $0.012 a minute when the AI talks 40% of the time. The top of the range is our estimate for a three-minute call if Google also charges for the whole conversation again at each turn; its docs do not say. Check the first real bill. `MAX_CALL_SECONDS` (10 minutes) and `MAX_CALLS` (10 at once) limit the damage.

## How it works

```text
Meta ──webhook `calls`──▶ API ──offer, prompt, tools──▶ media service ──▶ Gemini Live
Meta ◀─pre_accept, accept─ API ◀──what was said, tools── media service
Customer's phone ◀════════════ sound, WebRTC ═══════════▶ media service
```

- **API** (`server/src/services/calls/`): the webhook, the tenant, the Meta token, the tools and the record. Meta's call endpoint is only in `services/whatsapp/`.
- **Media service** (`media/`): sound only. It has no database access and no Meta token. It knows a call id, never which business it belongs to.
- We connect with `pre_accept`, then send `accept` with the same SDP, then let sound flow, so the caller's first words are not lost.
- The call is one message in the chat, with what was said. The team sees it, and the AI remembers it in later messages. Calls need no database migration.

The AI answers only if calls are switched on for the business, the chat is in AI mode, an agent is active, Admin has not switched off the AI or its voice, and there are AI credits left (on the business's own key: messages left in the plan). Otherwise the call is declined and shown as missed. The team gets an alert when a person has the chat, when credits or messages ran out, and when something broke. While calls are switched off, nothing is sent to Meta and the phone just rings out. If a teammate replies or takes the chat over, the AI hangs up. In a chat the AI steps aside in silence; on a call it says that the team will write, then says goodbye.

### Medical questions

The rule is kept, with one difference you should know about: **a speech model hears the question before we can check the words.** So:

1. The model's answer is held until the caller's words have been written down, checked with the same word list as chat, and followed by a third of a second without new words.
2. On a match, the model is cut off and a person is put on the chat. A new session that never heard the question reads out the fixed reply, which is also sent in writing. Then the call ends.
3. If the words do not arrive within 4 seconds, the answer is thrown away and the caller is asked to repeat.

If the telling word is written down late, after a harmless start and a pause, the caller hears the answer until that word arrives, and then it is cut. The word list covers English and Malayalam; for other languages only the instruction in the prompt applies, as in chat.

## Run the simulated call

Needs a local PostgreSQL with the migrations applied. Nothing is sent to Meta or Google.

```bash
cd media && npm ci && DATABASE_URL=postgresql://postgres:postgres@localhost:5432/whatsapp_agent npm test
```

The end-to-end test sends a signed `calls` webhook to the real API, connects a real WebRTC caller, and checks that each side hears the other's tone. Without `DATABASE_URL` that test is skipped. The WebRTC side was also checked in Linux containers, on x64 and ARM.

## Go live

Do this on the public **test number** first. Meta lets test numbers use calling without the 2,000-a-day messaging limit that other numbers need.

1. **Keep the API awake.** Move it to a paid Render instance.
2. **Create the server** and point a name at it, such as `calls.example.com`. Check outbound UDP on it:

   ```bash
   node -e 'const s=require("dgram").createSocket("udp4");s.on("message",(m,r)=>{console.log("UDP works",r.address);process.exit()});s.send(Buffer.concat([Buffer.from("000100002112a442","hex"),require("crypto").randomBytes(12)]),19302,"stun.l.google.com");setTimeout(()=>{console.log("UDP blocked");process.exit(1)},4000)'
   ```

3. **Make a shared secret** with `openssl rand -hex 32`. Copy `media/.env.example` to `media/.env` on the server and fill it in: the secret, `API_URL` (the Render address) and `GEMINI_API_KEY`. Use a key on a **paid** plan, because Google may use free-plan data to improve its products.
4. **Start the media service**, from the `media` folder:

   ```bash
   docker build -t calls-media . && docker run -d --name calls-media --restart unless-stopped --env-file .env -e HOST=0.0.0.0 -p 127.0.0.1:4100:4100 calls-media
   ```

   Put HTTPS in front of port 4100, for example with Caddy: `caddy reverse-proxy --from calls.example.com --to localhost:4100`. `https://calls.example.com/health` should answer `{"ok":true,"calls":0}`.
5. **Merge this branch into `main`** when you are ready to deploy. It needs no database migration, and nothing changes for customers until step 6.
6. **On Render**, set `CALLS_MEDIA_URL=https://calls.example.com` and `CALLS_MEDIA_SECRET` to the same secret, and deploy.
7. **In the app**, open WhatsApp and switch on **Voice calls**.
8. **In the Meta app dashboard**, under WhatsApp, Configuration, Webhook fields, subscribe to `calls`.
9. **Switch calling on for the test number.** This changes a Meta setting. The token is typed in, not saved in the shell history:

   ```bash
   read -s "TOKEN?Meta token: " && curl -X POST "https://graph.facebook.com/v27.0/PHONE_NUMBER_ID/settings" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"calling":{"status":"ENABLED"}}'; unset TOKEN
   ```

   It should answer `{"success":true}`. (`read -s "TOKEN?..."` is for zsh; in bash use `read -s -p "Meta token: " TOKEN`.)
10. **Call the test number** from a phone, and check: the greeting, talking over the AI, a booking question, a medical question, asking for a person, and hanging up from each side. Then read the call in the inbox.

**To stop:** switch off **Voice calls** in the app, which takes effect on the next call. Then send step 9 again with `"DISABLED"` so the call button goes away.

### Check on the first real call

- Meta's sample messages were read through a summary, so compare a real offer with `media/tests/helpers.js`.
- `gemini-live-1` accepts our setup message, and how well it speaks and writes down Malayalam. If the written words arrive late or wrong, step 3 of the medical check will ask people to repeat too often.
- `WHATSAPP_GRAPH_API_VERSION` defaults to `v21.0`. Meta's pages do not name a minimum for calls, so raise it if `pre_accept` is refused.
- The time between the caller finishing and the AI answering.

### Before real customers

- **Decide what a call costs a client.** A business needs AI credits left to be answered, but a call uses none yet. The cost is also missing from Admin.
- **Decide who may use calls.** Once step 6 is done, every business sees the **Voice calls** switch, and all their minutes go on the one Google key, "Do it yourself" accounts included. Admin can switch a business off with **AI voice messages and calls**.
- Say in the privacy policy that Google processes call sound and that what was said is kept in the chat. The sound itself is not stored by us.
- A caller who hides their number behind a username is not answered yet, because contacts are keyed by phone number.
- A media server restart ends the calls in progress, and those chats go to a person.

## Sources

- Meta: [user-initiated calls](https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/user-initiated-calls), [settings](https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/call-settings), [SIP](https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/sip), [pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/pricing), [reference](https://developers.facebook.com/documentation/business-messaging/whatsapp/calling/reference)
- Google: [Live API](https://aistudio.google.com/docs/live-api), [pricing](https://aistudio.google.com/docs/pricing)
- Hosting: [Render web services](https://render.com/docs/web-services), [Render free plan](https://render.com/docs/free), [Fly.io UDP](https://docs.fly.io/networking/udp-and-tcp), [DigitalOcean](https://www.digitalocean.com/pricing/droplets)
- Providers: [LiveKit connector](https://docs.livekit.io/telephony/connectors/whatsapp.md), [LiveKit pricing](https://livekit.com/pricing), [ElevenLabs SIP](https://elevenlabs.io/docs/eleven-agents/phone-numbers/sip-trunking.md), [ElevenLabs pricing](https://elevenlabs.io/pricing/agents), [Telnyx](https://developers.telnyx.com/docs/messaging/whatsapp/business-calling.md), [Twilio](https://www.twilio.com/docs/voice/whatsapp-business-calling)
