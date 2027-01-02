/**
 * Starting points for a kind of business. Only what the product can do today: no rule
 * here waits for an event that nothing sends. Facts we cannot know are left as [blanks].
 */

const COMMON_TOOLS = ["get_contact", "update_contact", "offer_choices", "handoff_to_human"];

export const QUICK_STARTS = Object.freeze({
  shop: {
    label: "Shop",
    description: "Answers about products, orders, delivery and returns.",
    form: { preset: "order", label: "Order request" },
    agent: {
      name: "Shop assistant",
      description: "Answers shop questions and passes problems to a person.",
      systemPrompt: [
        "You are the shop assistant for {{organization}}.",
        "Answer in the customer's language. Keep replies short and friendly.",
        "For products, prices, stock and orders, use the store tools. If you have no store tool, or it finds nothing, say you will check and pass the chat to a person. Never guess a price, a stock level or a delivery date.",
        "Before you look up an order, ask for its number. Never show one customer's order to another.",
        "Never promise a refund or a discount. Pass the chat to a person for damaged, wrong or missing items.",
      ].join(" "),
      tools: [...COMMON_TOOLS, "ecommerce_search_products", "ecommerce_get_order"],
    },
    rules: [
      {
        name: "Shop: order problems to a person",
        description: "Passes a chat about a damaged, wrong or missing item to your team.",
        words: "damaged, broken, wrong item, missing item, refund",
        note: "Problem with an order",
      },
    ],
    knowledge: [
      {
        title: "Delivery",
        tags: ["delivery", "shipping", "courier", "arrive", "track"],
        body: "We deliver to: [areas].\nDelivery takes: [days].\nDelivery costs: [amount]. Free over: [amount].\nHow customers follow an order: [how].",
      },
      {
        title: "Returns and refunds",
        tags: ["return", "refund", "exchange", "replace"],
        body: "Items can be returned within: [days].\nItems that cannot be returned: [list].\nHow to return: [steps].\nRefunds are paid within: [days].",
      },
      {
        title: "Ways to pay",
        tags: ["pay", "payment", "cash", "cod", "card", "upi"],
        body: "We accept: [ways to pay].\nCash on delivery: [yes or no, and any limit].\nWe never ask for card numbers or PINs in a chat.",
      },
    ],
  },
  clinic: {
    label: "Clinic",
    description: "Books visits and answers about hours and location. Gives no medical advice.",
    form: { preset: "live_booking", label: "Book a free time" },
    agent: {
      name: "Clinic reception",
      description: "Books visits. Passes anything medical to a person.",
      systemPrompt: [
        "You are the reception assistant for {{organization}}.",
        "Answer in the customer's language. Keep replies short, calm and polite.",
        "You only help with visits, opening hours, location and prices that are in your knowledge.",
        "Never give medical advice, and never comment on symptoms, medicines, doses or test results. Pass those to a person at once.",
        "Do not ask why someone wants a visit. In an emergency, tell them to call their local emergency number.",
        "Check free times with the booking tools before you offer one.",
      ].join(" "),
      tools: [...COMMON_TOOLS, "check_availability", "create_booking", "list_my_bookings", "change_booking", "cancel_booking"],
    },
    rules: [
      {
        name: "Clinic: results and prescriptions to a person",
        description: "Passes a chat about a report, a result or a prescription to your team.",
        words: "report, test result, lab result, prescription",
        note: "Asks about a result or prescription",
      },
    ],
    knowledge: [
      {
        title: "Opening hours and address",
        tags: ["open", "hours", "time", "address", "location", "where"],
        body: "We are open: [days and hours].\nAddress: [address].\nParking: [details].\nPhone for urgent matters: [number].",
      },
      {
        title: "Visits",
        tags: ["visit", "appointment", "doctor", "book", "cancel", "fee"],
        body: "Doctors and days: [list].\nA visit costs: [amount].\nPlease bring: [list].\nTo cancel, tell us at least: [hours] before.",
      },
    ],
  },
});
