import { prisma } from "../../db/prisma.js";
import { buildSystemContent, contentOf, enabledToolsFor } from "../ai/agent.js";
import { MEDICAL_PATTERNS, MEDICAL_REPLY } from "../ai/medical.js";
import { listActiveCategories } from "../integrations/index.js";
import { knowledgeFor } from "../knowledge/index.js";
import { listConversationMessages } from "../messages/service.js";
import { getTool } from "../tools/registry.js";

/** Everything the speech model is told: the same agent as the chat, on the phone. */

const HISTORY_LIMIT = 12;

// Buttons cannot be tapped during a call, and what it says is already the reply.
const CHAT_ONLY = new Set(["offer_choices", "send_whatsapp_message"]);

// In a chat the AI steps aside in silence. On the phone that would be a dead line.
const DESCRIPTIONS = {
  handoff_to_human:
    "Put a person from the team on this chat. They are alerted at once and answer in writing after the call. Use it when the caller asks for a person, when you cannot help, or when the request is sensitive. Give a short reason for the team, such as \"Wants a discount for 20 guests\".",
};

const CALL_TOOLS = [
  {
    name: "search_knowledge",
    description:
      "Look up what the business has written about a subject. Call it whenever the caller asks for a fact you were not given above, before saying you do not know.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "The subject, in a few words" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "end_call",
    description: "Hang up. Call it once the caller has said goodbye or needs nothing else, then say a short goodbye.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const CALL_STYLE = `## You are on a phone call
The customer rang you on WhatsApp and hears you speak. This replaces any instruction above about formatting or typed replies.
- Speak in the caller's language, the way a friendly person talks on the phone. Change language when they do. In Malayalam, use plain everyday speech, not formal or news Malayalam.
- One or two short sentences at a time, then let them speak. Ask one question at a time. Never read out lists, links or symbols.
- Say prices, dates and times as words. Repeat dates, guests and the total back, and book only after a clear yes.
- When you look something up, say so first, such as "One moment, let me check".
- Map pins, photos and forms go to their WhatsApp chat. Say you have sent it there.
- Read a booking reference out slowly.
- If the caller wants a person, or you cannot help, call handoff_to_human. Nobody can join this call, so say the team will reply in the chat, then say goodbye.
- If someone sincerely asks whether you are an AI, say yes.`;

/** What the owner chose for calls on the agent's page. */
const LANGUAGES = {
  "ml-IN": {
    rule: "Speak Malayalam: the everyday Malayalam of Kerala, with the English words people normally mix in. If the caller speaks another language, answer in that one.",
    greet: (name) => `Say exactly this: "നമസ്കാരം, ${name}-ന്റെ AI അസിസ്റ്റന്റ് ആണ്. എങ്ങനെ സഹായിക്കാം?"`,
  },
  "en-IN": {
    rule: "Speak Indian English. If the caller speaks another language, such as Malayalam, answer in that one.",
  },
};
export const CALL_LANGUAGES = Object.keys(LANGUAGES);

const chosenLanguage = (agent) => (LANGUAGES[agent.settings?.callLanguage] ? agent.settings.callLanguage : null);

function speechFor({ agent, organization, contact }) {
  const language = chosenLanguage(agent);
  return {
    language,
    // Without a choice Google works the language out by itself.
    languages: language ? [language, ...CALL_LANGUAGES.filter((code) => code !== language)] : [],
    vocabulary: [organization.name, agent.name, contact?.name].filter((name) => name && name.length <= 60),
  };
}

const greetingFor = (organization, language) =>
  LANGUAGES[language]?.greet
    ? `[The call has just connected. ${LANGUAGES[language].greet(organization?.name ?? "ഞങ്ങളുടെ സ്ഥാപനം")}]`
    : `[The call has just connected. Greet the caller in one short sentence: you are the AI assistant of ${organization?.name ?? "the business"}. Ask how you can help.]`;

export async function callTools({ agent, organization }) {
  const activeCategories = await listActiveCategories({ organizationId: organization.id });
  return enabledToolsFor({ agent, organization, channel: "whatsapp", activeCategories }).filter(
    (tool) => !CHAT_ONLY.has(tool.name),
  );
}

export async function buildBrief({ agent, conversation, callMessageId }) {
  const { organizationId } = conversation;
  const [organization, contact, messages] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId } }),
    prisma.contact.findFirst({ where: { id: conversation.contactId, organizationId } }),
    listConversationMessages({ organizationId, conversationId: conversation.id, take: HISTORY_LIMIT }),
  ]);
  const history = messages.filter((message) => message.id !== callMessageId);
  const [system, tools] = await Promise.all([
    buildSystemContent({ agent, organization, contact, conversation, history, onCall: true }),
    callTools({ agent, organization }),
  ]);
  const language = chosenLanguage(agent);
  const earlier = history.map(
    (message) => `${message.direction === "inbound" ? "Customer" : "You"}: ${contentOf(message)}`,
  );

  return {
    instructions: [
      system,
      CALL_STYLE,
      language ? `- ${LANGUAGES[language].rule}` : "",
      earlier.length ? `## Earlier in this chat\nFor background only.\n${earlier.join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    tools: [
      ...tools.map(({ name }) => {
        const { description, inputSchema } = getTool(name);
        return { name, description: DESCRIPTIONS[name] ?? description, inputSchema };
      }),
      ...CALL_TOOLS,
    ],
    greeting: greetingFor(organization, language),
    speech: speechFor({ agent, organization, contact }),
    // Slower, and never lets a word out before the caller's own are checked.
    strict: organization.settings?.callsStrict === true,
    screen: MEDICAL_PATTERNS.map(({ source, flags }) => ({ source, flags })),
    fixedLine: MEDICAL_REPLY,
  };
}

export async function searchKnowledge({ organizationId, query }) {
  const found = await knowledgeFor({ organizationId, channel: "whatsapp", query });
  return found ? { found } : { found: null, note: "Nothing is written about this. Offer to pass the question to the team." };
}
