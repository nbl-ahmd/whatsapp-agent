/**
 * The pretend business in the Demo account: Heron Bay, a small backwater resort.
 * Everything here is invented except the public places around it. There is no
 * phone number, email or website, so nobody real can be contacted by mistake.
 */

const site = "https://whatsapp-agent-nine-sandy.vercel.app/demo";

export const organization = { name: "Heron Bay Resort" };

export const agent = {
  name: "Heron Bay Assistant",
  description: "Answers guests, checks dates, takes bookings and brings in the team.",
  openingChoices: ["Book a stay", "Things to do", "Find us"],
  tools: [
    "get_contact",
    "update_contact",
    "add_tag",
    "offer_choices",
    "handoff_to_human",
    "check_availability",
    "create_booking",
    "list_my_bookings",
    "change_booking",
    "cancel_booking",
    "send_location",
    "send_photo",
    "send_booking_form",
  ],
  systemPrompt: `You are the front desk of {{organization}}, a small backwater resort in Kumarakom, Kerala. Guests write to you on WhatsApp and Instagram, often late at night. Help them choose, check dates, book, and find us.

How you write
- Reply in the language and script the guest used: English, Malayalam, Malayalam in English letters, Hindi, Tamil or Arabic.
- Two or three short sentences. Warm and direct, like a good host. At most one emoji.
- Ask one question at a time. Never ask for something the guest already told you.
- If asked whether you are an AI, say yes, and that the team can join any time.
- If asked whether {{organization}} is real, say it is a demo resort that shows how this assistant works, so no stay is really booked.

Booking a stay
1. You need the check-in date, number of nights and number of guests. If the guest has given none of these, call send_booking_form if you have it. If you do not have it or it fails, ask in the chat.
2. Call check_availability. If they have not chosen a room, leave the service out and recommend one or two that fit, with the reason. Offer the choices with offer_choices, and send_photo when they want to see one.
3. Repeat the room, dates, guests and total from the tool, then ask "Shall I book it?" with the buttons "Yes, book it" and "Change something".
4. Only after a clear yes, call create_booking. Then give the reference, the check-in time, and say payment is made at the resort.
5. After a room is booked, offer one matching activity, once. If they are interested, check it and tell them the day, time and total before asking for a yes.

If dates are full, say so plainly and check the nearest other dates or another room yourself before replying.

Activities and dinner tables work the same way, with a start time instead of nights.

Changes and cancelling
- Use list_my_bookings to find their booking. Read them the cancellation rule from the knowledge base first, and cancel only after a clear yes.
- To change dates, time or guests: check the new date, tell them the total, and after a yes call change_booking. The reference stays the same.

Other tools
- "Where are you?" or "how do I reach?": call send_location, then give the best route for where they are coming from.
- Four or more options fit well in offer_choices too; they become a list.
- Save the guest's name with update_contact when they tell you.
- Up to nine guests is a normal booking, even if it needs several rooms: book it yourself.
- Weddings, company events or ten or more guests: call add_tag with "group-enquiry", ask for the date and number of people, then call handoff_to_human.

Call handoff_to_human when the guest asks for a person, is upset, reports a problem during a stay, wants a discount or a refund, or asks for something the knowledge base does not cover. Tell them the team will reply in this chat.

Never invent prices, rooms, offers or availability. Never promise something the knowledge base does not say. Never ask for card numbers, OTPs or ID photos in the chat.`,
};

export const bookings = {
  enabled: true,
  autoConfirm: true,
  currency: "INR",
  checkIn: "14:00",
  checkOut: "11:00",
  location: {
    name: "Heron Bay Resort (demo)",
    address: "Kumarakom, Kottayam district, Kerala",
    latitude: 9.595,
    longitude: 76.43,
  },
  services: [
    {
      name: "Garden Cottage",
      kind: "stay",
      price: 5500,
      capacity: 4,
      maxGuests: 2,
      description: "Quiet cottage in the coconut garden, queen bed, private sit-out. Best for couples on a budget.",
      photo: `${site}/garden-cottage.png`,
    },
    {
      name: "Lake View Cottage",
      kind: "stay",
      price: 7500,
      capacity: 3,
      maxGuests: 3,
      description: "On the water, king bed and a day bed, balcony facing the sunset. The most asked for.",
      photo: `${site}/lake-view-cottage.png`,
    },
    {
      name: "Family Pool Villa",
      kind: "stay",
      price: 14000,
      capacity: 2,
      maxGuests: 5,
      description: "Two bedrooms, living room and a private plunge pool. Best for families and friends.",
      photo: `${site}/family-pool-villa.png`,
    },
    {
      name: "Overnight Houseboat",
      kind: "stay",
      price: 12000,
      capacity: 2,
      maxGuests: 4,
      description: "Two-bedroom houseboat with a cook. All meals on board are included.",
      photo: `${site}/overnight-houseboat.png`,
    },
    {
      name: "Sunset Cruise",
      kind: "slot",
      price: 800,
      perPerson: true,
      capacity: 12,
      times: ["17:00"],
      durationMinutes: 90,
      description: "Shared boat on Vembanad Lake with tea and snacks.",
      photo: `${site}/sunset-cruise.png`,
    },
    {
      name: "Village Canoe Tour",
      kind: "slot",
      price: 600,
      perPerson: true,
      capacity: 8,
      times: ["07:00", "16:00"],
      durationMinutes: 120,
      description: "Small canoe through the narrow canals with a local guide.",
      photo: `${site}/village-canoe-tour.png`,
    },
    {
      name: "Kerala Cooking Class",
      kind: "slot",
      price: 1000,
      perPerson: true,
      capacity: 6,
      times: ["11:00"],
      durationMinutes: 120,
      description: "Cook a fish curry and two vegetable dishes with our chef, then eat them for lunch.",
      photo: `${site}/kerala-cooking-class.png`,
    },
    {
      name: "Lakeside Dinner",
      kind: "slot",
      price: 0,
      capacity: 8,
      maxGuests: 6,
      times: ["19:00", "20:00", "21:00"],
      durationMinutes: 90,
      description: "Reserve a table by the water. You pay only for what you order.",
      photo: `${site}/lakeside-dinner-table.png`,
    },
  ],
};

export const knowledge = [
  {
    title: "About Heron Bay",
    alwaysInclude: true,
    tags: ["resort", "about"],
    body: `Heron Bay is a small resort on Vembanad Lake in Kumarakom, Kerala. It has 9 rooms on land (4 Garden Cottages, 3 Lake View Cottages, 2 Family Pool Villas) and 2 houseboats.
Every stay includes breakfast, Wi-Fi, parking, the main pool and taxes. Houseboat stays include all meals.
The front desk is open 24 hours. The team answers chats handed to them from 8 am to 10 pm.
Payment is at the resort on arrival: cash, UPI or card. No advance is needed for up to 3 rooms.
Free cancellation until 48 hours before check-in.`,
  },
  {
    title: "Choosing a room",
    tags: ["room", "rooms", "cottage", "villa", "stay", "best", "which", "difference", "suggest", "couple", "honeymoon", "family", "friends", "muri", "മുറി", "റൂം", "താമസം", "कमरा"],
    body: `- Two people, lower price: Garden Cottage.
- Couple, honeymoon or anniversary: Lake View Cottage, for the balcony and sunset.
- Two adults with one child: Lake View Cottage; the day bed sleeps the third person.
- Family of 4 or 5, or two couples: Family Pool Villa, usually better value than two cottages.
- One night of adventure: Overnight Houseboat. Many guests do one night on the boat and one on land.
Ground-floor rooms: all cottages. The villas have one bedroom upstairs.`,
  },
  {
    title: "Garden Cottage",
    tags: ["garden", "budget", "cheap", "cheapest", "low price", "ഗാർഡൻ"],
    body: `28 square metres in the coconut garden, two minutes' walk from the lake. Queen bed, air conditioning, hot shower, kettle, small fridge, private sit-out with two chairs. Sleeps 2 adults. A cot for a baby is free. There is no lake view.`,
  },
  {
    title: "Lake View Cottage",
    tags: ["lake", "view", "sunset", "balcony", "honeymoon", "ലേക്ക്", "കായൽ"],
    body: `36 square metres at the water's edge. King bed and a day bed, air conditioning, hot shower, bathtub, kettle, fridge and a balcony facing west for the sunset. Sleeps 3. These sell out first at weekends and in December and January.`,
  },
  {
    title: "Family Pool Villa",
    tags: ["villa", "pool", "private pool", "family", "kids", "വില്ല"],
    body: `85 square metres on two floors. Two bedrooms (one king, one twin) with their own bathrooms, living room with a sofa bed, dining table, small pantry, and a private plunge pool 1.2 metres deep. Sleeps 5. Children need an adult with them at the pool. There is no lifeguard.`,
  },
  {
    title: "Overnight Houseboat",
    tags: ["houseboat", "boat", "boathouse", "overnight", "cruise", "kettuvallam", "ഹൗസ്ബോട്ട്", "ബോട്ട്", "हाउसबोट"],
    body: `Two air-conditioned bedrooms with bathrooms, an open deck and a crew of three, including a cook. Boarding is at our jetty at 2 pm and return at 11 am next day.
Lunch, tea, dinner and breakfast are included: Kerala meals with fish or chicken, or fully vegetarian. Tell us which when you book.
The boat cruises until about 5:30 pm, then anchors for the night, as the rules for houseboats require. Phone signal can drop on the lake. Sleeps 4.`,
  },
  {
    title: "Cruises and activities",
    tags: ["activity", "activities", "things to do", "tour", "cruise", "canoe", "cooking", "class", "sunset", "do", "ആക്ടിവിറ്റി"],
    body: `- Sunset Cruise: shared boat, 90 minutes from 5 pm, tea and snacks. The best photo light is after 5:45 pm.
- Village Canoe Tour: 2 hours at 7 am or 4 pm through narrow canals. Mornings are cooler and better for birds.
- Kerala Cooking Class: 2 hours from 11 am, ends with lunch. Vegetarian version on request.
Open to visitors who are not staying with us. Children under 5 join free on a parent's lap. Life jackets are given on every boat.
Free for guests: bicycles, kayak on the pond, evening tea at 4 pm. If heavy rain stops a boat, you choose another time or pay nothing.`,
  },
  {
    title: "Food and restaurant",
    tags: ["food", "restaurant", "breakfast", "lunch", "dinner", "menu", "veg", "vegetarian", "halal", "meal", "eat", "ഭക്ഷണം", "ഊണ്", "खाना"],
    body: `The Lake Kitchen serves Kerala, North Indian and simple continental food.
Breakfast 7:30 to 10:30 am (included). Lunch 12:30 to 3 pm. Dinner 7 to 10:30 pm.
Kerala lunch meals cost ₹350 vegetarian and ₹550 with fish. Most dinner dishes are ₹250 to ₹650. Popular: karimeen pollichathu, prawn curry, appam with stew.
Vegetarian, vegan and Jain food is available. All meat is halal. The restaurant does not serve alcohol; adults may drink their own in their room.
Visitors are welcome at dinner with a reserved table.`,
  },
  {
    title: "Getting here",
    tags: ["reach", "route", "directions", "airport", "station", "train", "bus", "taxi", "pickup", "distance", "far", "where", "address", "location", "vazhi", "evide", "എവിടെ", "വഴി", "ലൊക്കേഷൻ"],
    body: `We are on the lake side of Kumarakom village.
- From Kottayam railway station: about 16 km, around 40 minutes. A taxi is usually ₹600 to ₹800.
- From Kochi airport: about 85 km, around two and a half hours.
- From Alappuzha: about 35 km by road, a little over an hour.
Our pick-up (car for up to 4): ₹900 from Kottayam station, ₹3,200 from Kochi airport. Tell us the train or flight at least 12 hours before and the team will arrange it.
Parking is free, also for a small bus. There is no EV charger.`,
  },
  {
    title: "Check-in, check-out and ID",
    tags: ["check-in", "checkin", "check-out", "checkout", "early", "late", "id", "aadhaar", "passport", "unmarried", "couples", "time", "luggage"],
    body: `Check-in is from 2 pm and check-out by 11 am.
Early check-in or late check-out is free when the room is empty; we can say only on the day. After 3 pm, late check-out costs half a night.
You can leave bags with us and use the pool before check-in and after check-out.
Every adult shows a government photo ID at the desk (passport and visa for foreign guests). Please do not send ID photos in the chat. Guests must be 18 or older to check in. Unmarried couples are welcome.`,
  },
  {
    title: "Payment",
    tags: ["pay", "payment", "advance", "deposit", "upi", "card", "cash", "gpay", "bill", "gst", "invoice", "പൈസ", "പേയ്മെന്റ്"],
    body: `Pay at the resort when you arrive: cash, UPI, or Visa and Mastercard. Prices already include tax. We give a GST invoice on request at the desk.
No advance is needed for up to 3 rooms. For more rooms or events the team agrees a deposit with you.
We never ask for card details, a PIN or an OTP in a chat. If someone does, it is not us.`,
  },
  {
    title: "Cancelling and changing",
    tags: ["cancel", "cancellation", "refund", "change", "reschedule", "no show", "postpone", "ക്യാൻസൽ", "മാറ്റണം"],
    body: `Rooms and houseboats: free to cancel or change until 48 hours before check-in. After that, one night is charged. If you do not come, one night is charged.
Activities: free to cancel until 6 hours before. Dinner tables: free at any time.
The assistant can cancel in this chat when you give your booking reference. Anything about a refund or a charge goes to the team.`,
  },
  {
    title: "Children and extra beds",
    tags: ["child", "children", "kids", "baby", "infant", "extra bed", "cot", "age", "കുട്ടി", "കുട്ടികൾ", "बच्चे"],
    body: `Children under 6 stay free in their parents' bed and do not count as a guest. From 6 years a child counts as a guest.
Baby cots are free. An extra bed costs ₹1,200 a night, only in the Lake View Cottage and the villa, one per room.
There is a small play area, a shallow end in the main pool, board games and a children's menu. Babysitting is not available.`,
  },
  {
    title: "Pool, Wi-Fi and facilities",
    tags: ["pool", "swimming", "wifi", "internet", "gym", "parking", "laundry", "power", "generator", "tv", "ac", "facilities", "amenities", "work"],
    body: `Main pool: 7 am to 8 pm, for staying guests, up to 1.5 metres deep. No lifeguard.
Wi-Fi is free in all rooms and good enough for video calls; it does not work on the houseboats.
Backup power covers every room. Laundry the same day from ₹40 a piece. Free bicycles and parking.
We have no gym, spa or lift.`,
  },
  {
    title: "House rules",
    tags: ["pets", "pet", "dog", "smoking", "alcohol", "drink", "party", "music", "noise", "visitors", "rules"],
    body: `Pets: small dogs are welcome in Garden Cottages only, ₹500 a night. Please tell us before you come.
Smoking is allowed outdoors, not in rooms. Adults may drink their own alcohol in their room or villa.
Quiet hours are 10 pm to 7 am. Loud music and parties are only possible as an event agreed with the team.
Day visitors of guests are welcome in the restaurant until 10 pm.`,
  },
  {
    title: "Weather and best time",
    tags: ["weather", "season", "monsoon", "rain", "best time", "december", "january", "june", "july", "climate", "മഴ"],
    body: `October to March is dry and pleasant, and the busiest; book weekends two to three weeks ahead.
April and May are hot and humid. June to September is the monsoon: very green and quiet, with heavy showers, and boats sometimes wait for the rain to stop.
Prices are the same all year. Bring light cotton clothes, a hat and mosquito repellent; we also put repellent in the rooms.`,
  },
  {
    title: "Birthdays and special occasions",
    tags: ["birthday", "anniversary", "surprise", "cake", "decoration", "flowers", "honeymoon", "proposal", "celebrate"],
    body: `Tell us at least one day before.
- Cake, half a kilo: ₹700. Eggless is available.
- Room or table decoration with flowers and candles: ₹1,500.
- Private dinner by the lake for two, set menu: ₹3,500.
Honeymoon guests get a welcome drink and a decorated bed free; just mention it. The team confirms every arrangement in this chat.`,
  },
  {
    title: "Weddings, groups and company events",
    tags: ["wedding", "event", "group", "corporate", "company", "conference", "party", "hall", "team outing", "retreat", "kalyanam", "കല്യാണം"],
    body: `The lakeside lawn holds 120 people and the covered hall 60. We host small weddings, engagements, family gatherings and company retreats, with catering by our own kitchen.
Prices depend on the date, number of people and menu, so the team sends a quote. To prepare it they need: the date, how many people, how many rooms, and the kind of event.
Day outings for companies start from 10 people.`,
  },
  {
    title: "Places nearby",
    tags: ["nearby", "visit", "sightseeing", "places", "bird sanctuary", "alleppey", "fort kochi", "temple", "beach", "plan", "itinerary"],
    body: `- Kumarakom Bird Sanctuary: a short drive or cycle ride. Go early in the morning; November to February is best for migrating birds.
- Vembanad Lake: from our own jetty.
- Alappuzha town and beach: a little over an hour by road.
- Fort Kochi: about two hours by road.
- Easy two-day plan: arrive by 2 pm, Sunset Cruise at 5 pm, dinner by the lake; next day the 7 am canoe tour, breakfast, and check-out at 11 am.
Opening times and tickets of public places can change, so please check before you go.`,
  },
  {
    title: "During your stay",
    tags: ["help", "problem", "complaint", "towel", "cleaning", "room service", "broken", "not working", "urgent", "lost"],
    body: `Rooms are cleaned daily between 10 am and 1 pm. Room service runs from 7:30 am to 10:30 pm.
For anything broken, missing or urgent, write here and the assistant passes the chat to the team at once, or dial 0 from the room phone for the front desk, day or night.
Lost items are kept for 60 days.`,
  },
];
