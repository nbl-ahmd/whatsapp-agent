# Demo kit: Heron Bay Resort

A made-up backwater resort for showing the product. It does not exist, and the AI
says so if someone asks. Resorts suit this product well: guests ask the same
questions at all hours, in several languages, and a slow reply loses a booking.

Everything entered in the Demo account is in [demo/heron-bay.mjs](demo/heron-bay.mjs).

## Before you start

- Sign in to the Demo account and open **Bookings** and **Inbox** on a laptop.
- Use a phone added as a recipient on Meta's test page (five at most). A customer
  cannot try it on their own phone yet.
- Send "hi" a few minutes early to wake the server up.

## The five-minute demo

Message **+1 555-668-9897** on WhatsApp.

| Say this to the customer | Send this | What to point out |
| --- | --- | --- |
| "It's 11 at night. A guest finds you." | `Hi` | An instant welcome with buttons |
| "They ask how to find you." | `Where are you? I'm coming from Kochi airport` | A real map pin, then the route |
| "They want a room." | `Room for 2 this Saturday, one night` | It checks real availability and suggests rooms to tap |
| "They want to see it." | `Show me the lake view one` | A picture with the current price |
| "They book." | `Book it`, then `Yes` | It repeats dates and total first, then gives a reference |
| "Your team sees it." | Open **Bookings** | The booking is there, and that room is now taken |
| "In their own language." | A **voice message** in Malayalam, asking about children or food | It listens and answers by voice in Malayalam |
| "Something needs a person." | `We want to have a wedding for 80 people` | It takes the details and passes the chat to your team |
| "You take over." | Reply from the **Inbox** | The AI stays quiet while a person has the chat |

Afterwards press **Return to AI** in the Inbox, or the next demo gets no AI
replies. Cancel test bookings on the Bookings page to free the rooms.

## More to show

- **Nothing sold twice:** there are two houseboats. Ask for `Both houseboats this
  Friday night, 4 people`, book them, then ask for one more.
- **Changing plans:** `Can I move my room to Sunday?` The reference stays the same.
  Or `Cancel my booking`: it explains the rule, asks, then cancels.
- **Your prices, not guesses:** change a price under Bookings, What can be booked.
  The next answer uses it.
- **Campaigns:** send an approved template to guests who opted in.
- **No phone to hand?** WhatsApp, Try it, "Pretend to be a customer".

## Do not promise yet

- **Forms inside WhatsApp and booking reminders.** Both are built. Meta sends
  forms only for verified businesses, and a reminder needs an approved template.
- **Phone calls answered by the AI.** WhatsApp allows it; we have not built it.
- **Taking payment in the chat.** Guests pay at the resort.
- **Managed set-up for customers.** It needs Meta's approval first.
- **Medical questions or selling medicines.** Medical questions always go to a person.
