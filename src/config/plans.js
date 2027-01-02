/** Names of the plans and of what they limit. The numbers come from the server. */
export const PLAN_NAMES = { trial: "Trial", starter: "Starter", growth: "Growth", unlimited: "Unlimited" };

export const LIMIT_NAMES = {
  aiCredits: "AI credits a month",
  monthlyMessages: "Messages a month",
  activeContacts: "Active contacts a month (shown only, never blocks)",
  whatsappNumbers: "WhatsApp numbers",
  instagramAccounts: "Instagram accounts",
  teamMembers: "Team members",
  automations: "Automations",
};

export const METHOD_NAMES = { upi: "UPI", bank: "Bank transfer", card: "Card", cash: "Cash", other: "Other" };

export const PAYMENT_STATES = {
  none: { tone: "zinc", label: "No price set" },
  unpaid: { tone: "amber", label: "Not paid yet" },
  paid: { tone: "green", label: "Paid" },
  due_soon: { tone: "amber", label: "Due soon" },
  overdue: { tone: "red", label: "Overdue" },
};
