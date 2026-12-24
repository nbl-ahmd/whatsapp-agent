# Launch plan

Checked on 24 December 2026. Meta changes these rules often, so open the linked
page again before acting on a step.

## The short answer

1. **Start now with own-key accounts.** Run a small free WhatsApp beta with
   about five businesses. This needs no registered company and no Meta approval.
2. **Register the smallest legal business your country allows, in parallel.**
   Managed accounts cannot open without Meta business verification, and that is
   checked against business records.
3. **Then get verified, pass App Review, build Embedded Signup, and invite the
   managed waiting list.**

A WhatsApp partner such as 360dialog is not a way around step 2.

## What each route allows

| | Without a registered business | With one |
| --- | --- | --- |
| WhatsApp, customer's own Meta app | Yes, now | Yes |
| WhatsApp, managed by us | No | Yes, after verification and App Review |
| Instagram DMs, customer's own app | Testing only: works for people with a role in the app. The public is unconfirmed | Yes, after App Review |
| Instagram comment to DM for the public | No. Meta asks for Advanced Access | Yes, after App Review |
| Taking payment | Possible through some providers, see below | Yes |

## Route A: no registered business

**How it works.** Each customer creates a Meta app, connects their own WhatsApp
account, and pastes their keys. Meta says a business using the API for itself
needs neither Advanced Access nor App Review ([App Review][review]).

**One thing to confirm with Meta.** The same page says an app that *other
businesses* use needs Advanced Access. Here each customer uses their own app,
but our software acts for them. Meta's pages do not address that case. Ask Meta
support before charging many customers this way.

**What customers must know**

- The free test number reaches five approved phones only ([Meta][start]). It is
  for demos. Real customers need a real number.
- A new business portfolio can start chats with 250 people per 24 hours.
  Answers to people who write first do not count ([limits][limits]).
- Since 1 October 2026 Meta includes 1,000 service replies per number per
  month, then charges. Without a payment method it stops delivering them
  ([pricing][pricing]).
- They pay Meta and their AI provider directly.

**Do the setup with them.** Creating a Meta app is the hardest part. Do it
together on a call and note where they get stuck. The customer types their own
keys.

**Taking payment.** Do not charge during the beta. After that:

- Paddle sells for you and handles sales tax. It skips its business check for
  sole traders ([Paddle][paddle]). Confirm your country before relying on it.
- Razorpay accepts unregistered individuals in India, Malaysia, Singapore and
  the US ([Razorpay][razorpay]).
- Do not choose Lemon Squeezy. It has closed to new sellers and shuts down on
  31 March 2027 ([notice][lemon]).

Taking money can create tax or registration duties. Ask a local accountant.

## Route B: with a registered business

1. **Business verification.** You need a business name, address, phone, email
   and website ([Tech Provider steps][provider]). Guides say a sole
   proprietorship with a matching registration usually works and a personal ID
   does not ([guide][verify]). That is not Meta's own wording. Meta's document
   list could not be read, so check it in Business Settings for your country.
2. **App Review for WhatsApp.** Request `whatsapp_business_messaging` and
   `whatsapp_business_management`, with a separate video and description for
   each. Meta says about 24 hours on average ([App Review][review]). Allow time
   for a rejection.
3. **App Review for Instagram.** Needs a privacy policy, a test login for the
   reviewer and a recording per permission ([Instagram][ig]).
4. **Build Embedded Signup**, version 4. It is Phase 11 in `AGENTS.md` and is
   not built. After App Review you may add 10 accounts per 7 days, or 200 after
   Access Verification ([Embedded Signup][signup]).
5. **Invite the waiting list.** Set each account with
   `npm run account:set -- <slug> managed`.

Customers still add their own payment method for WhatsApp, so "managed" does not
mean one bill for Meta's charges unless a Solution Partner arrangement is made.

**Why not a partner?** 360dialog's own docs say software companies must enroll
as Tech Providers too ([360dialog][dialog]), and its partner page starts at €250
a month. It could help later with support, but it does not save the steps above.

## Order of work

| When | Do | Move on when |
| --- | --- | --- |
| Week 1 | Release this version. Finish the "before strangers sign up" list | A stranger can sign up safely |
| Weeks 2 to 4 | Set up five businesses by hand, free, WhatsApp first | Three use it weekly |
| Weeks 2 to 6 | Register the business. Start verification | Meta shows Verified |
| Weeks 5 to 8 | Fix what the five asked for. Charge the next five | Two people pay |
| After verification | App Review, Embedded Signup, waiting list | First managed account is live |

The weeks are targets, not promises. Registration time depends on your country.

Good first testers have many repeated questions: salons, bakeries, tutors,
small shops, rental agencies. **Leave the pharmacy until later.** It involves
health data, WhatsApp bans medicine sales, and it needs a stable, managed
service.

## Before strangers sign up

- [ ] Release this version. It stops new accounts from using our own Meta and AI
      keys, and stops forged messages between accounts.
- [ ] Move the backend to a paid Render plan. Free services sleep after 15
      minutes and take about a minute to wake, and Render says not to use them
      in production ([Render][render]).
- [ ] Move the frontend to Vercel Pro before charging. Hobby is for personal,
      non-commercial use ([Vercel terms][vercel]).
- [ ] Switch on password reset and email verification. Both are built. They need
      a domain verified with Resend and two settings on Render.
- [ ] Have a lawyer read the privacy, terms and data deletion pages. They are
      drafts written from what the code does.
- [ ] Set real plan limits and prices. The current ones are placeholders.
- [ ] Put a support contact in the help menu.
- [ ] Say on the website that this answers questions about the customer's own
      business. WhatsApp has barred general-purpose AI assistants since 15
      January 2026 ([report][ai]).

## Monthly cost

| Item | From |
| --- | --- |
| Render, smallest always-on service | $7 |
| Vercel Pro | $20 |
| Neon database | $0 on Free, then by use |
| **Total before AI and domain** | **about $27** |

Own-key customers pay for their own AI. Managed customers would use ours, so set
their price only after measuring real AI use in the beta.

## Pricing

AiSensy lists plans from ₹1,500 a month and Wati from ₹2,499
([AiSensy's comparison][price], a competitor's page). An own-key plan should cost
clearly less, because the customer does more of the work. Ask the five testers
what they would pay before fixing a number.

## Not confirmed

- Whether Instagram DMs from the general public arrive without App Review.
  Meta requires the app to be Live and does not say more. Test it with a
  person who has no role in the app. One hopeful sign: another business's
  automated DM did reach our own live account
- Whether Meta accepts one vendor running many customers' own apps
- Meta's accepted documents for your country
- Whether Paddle or Razorpay will accept you in your country
- Whether Access Verification is being dropped. One guide says so; Meta's page
  still lists it

[review]: https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review
[start]: https://developers.facebook.com/docs/whatsapp/cloud-api/get-started/
[limits]: https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits
[pricing]: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
[paddle]: https://www.paddle.com/help/start/account-verification/what-is-business-verification
[razorpay]: https://razorpay.com/docs/payments/set-up/
[lemon]: https://docs.lemonsqueezy.com/help/payments/merchant-of-record
[provider]: https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers
[verify]: https://www.tryadeli.com/blog/meta-business-verification-individual-developer
[ig]: https://developers.facebook.com/documentation/instagram-platform/app-review
[signup]: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview/
[dialog]: https://docs.360dialog.com/partner/get-started/tech-provider-program
[render]: https://render.com/docs/free
[vercel]: https://vercel.com/legal/terms
[ai]: https://techcrunch.com/2025/10/18/whatssapp-changes-its-terms-to-bar-general-purpose-chatbots-from-its-platform
[price]: https://aisensy.com/aisensy-vs-interakt-vs-wati
