import { unreachable } from "../../lib/unreachable.js";
import { AUTOMATION_ACTION, CONVERSATION_MODE } from "../../lib/constants.js";
import { logger } from "../../lib/logger.js";
import { assertPublicUrl } from "../../lib/publicUrl.js";
import {
  addContactTag,
  removeContactTag,
} from "../contacts/service.js";
import {
  assignConversation,
  recordConversationActivity,
  setConversationMode,
  setConversationVariables,
} from "../conversations/service.js";
import {
  sendCommentReply,
  sendFlowMessage,
  sendFlowTemplateMessage,
  sendTemplateMessage,
  sendToConversation,
} from "../messages/outbound.js";
import { runAgentForConversation } from "../ai/agent.js";
import { isMedicalQuestion, MEDICAL_REPLY } from "../ai/medical.js";
import { prisma } from "../../db/prisma.js";

/**
 * Automation actions. Every action returns a small, serializable result object
 * that lands in `AutomationRun.result` and therefore on the Logs page.
 */

const MAX_INLINE_DELAY_MS = 5000;

/** `{{contact.name}}`-style templating so messages can be personalized. */
export function renderTemplate(text, context) {
  const replacements = {
    "{{contact.name}}": context.contact?.name ?? context.contact?.profileName ?? "there",
    "{{contact.phone}}": context.contact?.waId ?? "",
    "{{contact.email}}": context.contact?.email ?? "",
    "{{conversation.id}}": context.conversation?.id ?? "",
    "{{message.text}}": context.event?.text ?? "",
    "{{organization}}": context.organizationName ?? "our team",
  };

  let output = String(text ?? "");
  for (const [token, value] of Object.entries(replacements)) {
    output = output.split(token).join(value ?? "");
  }
  return output;
}

async function callWebhook(action, context) {
  try {
    await assertPublicUrl(action.url, "webhook url");
  } catch (error) {
    return { url: action.url, ok: false, error: error.message };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    const response = await fetch(String(action.url), {
      method: (action.method ?? "POST").toUpperCase(),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: context.event?.type ?? null,
        organizationId: context.organizationId,
        contact: context.contact
          ? { id: context.contact.id, waId: context.contact.waId, tags: context.contact.tags }
          : null,
        conversation: context.conversation ? { id: context.conversation.id } : null,
        data: action.body ?? {},
      }),
      // A redirect could lead back inside the network the check just ruled out.
      redirect: "manual",
      signal: controller.signal,
    });

    return { url: action.url, status: response.status, ok: response.ok };
  } catch (error) {
    return { url: action.url, ok: false, error: unreachable("that address", error, action.method ?? "POST").message };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Execute one action.
 *
 * @returns {Promise<{ type: string, ok: boolean, [key: string]: unknown }>}
 */
export async function executeAction(action, context) {
  const { organizationId, conversation, contact } = context;

  // Templates and Flows exist only on WhatsApp.
  const whatsappOnly = [AUTOMATION_ACTION.SEND_TEMPLATE, AUTOMATION_ACTION.SEND_FLOW];
  if (conversation?.channel === "instagram" && whatsappOnly.includes(action.type)) {
    return { type: action.type, ok: false, error: "Only available on WhatsApp" };
  }

  switch (action.type) {
    case AUTOMATION_ACTION.SEND_MESSAGE: {
      const comment = context.event?.comment;
      if (comment) {
        // A medical question never gets the rule's text; a person takes it.
        const medical = isMedicalQuestion(context.event.text);
        const text = medical
          ? MEDICAL_REPLY
          : renderTemplate(action.text, { ...context, contact: { name: comment.username } });
        const sent = await sendCommentReply({ organizationId, comment, text, essential: medical });
        if (medical) {
          const conversationId = sent.message.conversationId;
          await setConversationMode({
            organizationId,
            conversationId,
            mode: CONVERSATION_MODE.HUMAN,
            reason: "Medical question in a comment",
          });
          // The comment is not a message, so show the question where the team looks.
          await recordConversationActivity(conversationId, {
            preview: `Medical comment: ${context.event.text}`,
          });
          context.handoff = true;
        }
        return { type: action.type, ok: true, messageId: sent.message.id, text, medical };
      }
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };
      const text = renderTemplate(action.text, context);
      const { message } = await sendToConversation({
        idempotencyKey: context.actionKey,
        organizationId,
        conversation,
        contact,
        text,
      });
      return { type: action.type, ok: true, messageId: message.id, text };
    }

    case AUTOMATION_ACTION.SEND_TEMPLATE: {
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };
      const { message } = await sendTemplateMessage({
        idempotencyKey: context.actionKey,
        organizationId,
        phoneNumberId: conversation.phoneNumberId,
        contactId: contact.id,
        name: action.name,
        language: action.language ?? "en_US",
        components: action.components,
      });
      return { type: action.type, ok: true, messageId: message.id, template: action.name };
    }

    case AUTOMATION_ACTION.ADD_TAG:
      await addContactTag({ organizationId, contactId: contact.id, tag: action.tag });
      return { type: action.type, ok: true, tag: action.tag };

    case AUTOMATION_ACTION.REMOVE_TAG:
      await removeContactTag({ organizationId, contactId: contact.id, tag: action.tag });
      return { type: action.type, ok: true, tag: action.tag };

    case AUTOMATION_ACTION.ASSIGN_AGENT: {
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };
      await assignConversation({
        organizationId,
        conversationId: conversation.id,
        userId: action.userId ?? null,
      });
      return { type: action.type, ok: true, userId: action.userId ?? null };
    }

    case AUTOMATION_ACTION.SET_VARIABLE: {
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };
      await setConversationVariables({
        organizationId,
        conversationId: conversation.id,
        variables: { [action.key]: action.value },
      });
      return { type: action.type, ok: true, key: action.key, value: action.value };
    }

    case AUTOMATION_ACTION.HANDOFF_HUMAN: {
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };
      await setConversationMode({
        organizationId,
        conversationId: conversation.id,
        mode: CONVERSATION_MODE.HUMAN,
        reason: action.note || "An auto-reply rule passed this on",
      });
      context.handoff = true;
      return { type: action.type, ok: true, note: action.note ?? null };
    }

    case AUTOMATION_ACTION.AI_AGENT: {
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };
      const result = await runAgentForConversation({
        organizationId,
        conversationId: conversation.id,
        triggerMessageId: context.event.messageId ?? null,
      });
      return { type: action.type, ok: true, replied: Boolean(result.replied), skipped: result.skipped ?? null };
    }

    case AUTOMATION_ACTION.DELAY: {
      const ms = Number(action.seconds) * 1000;
      if (ms > MAX_INLINE_DELAY_MS) {
        return {
          type: action.type,
          ok: true,
          deferred: true,
          seconds: Number(action.seconds),
          note: "Delays over 5s need the background queue driver; the run continued immediately.",
        };
      }
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { type: action.type, ok: true, seconds: Number(action.seconds) };
    }

    case AUTOMATION_ACTION.WEBHOOK: {
      const result = await callWebhook(action, context);
      return { type: action.type, ok: Boolean(result.ok), ...result };
    }

    case AUTOMATION_ACTION.SEND_FLOW: {
      if (!conversation) return { type: action.type, ok: false, error: "no conversation in context" };

      const templateName = action.templateName ?? action.template_name;
      if (templateName) {
        const { message } = await sendFlowTemplateMessage({
        idempotencyKey: context.actionKey,
          organizationId,
          phoneNumberId: conversation.phoneNumberId,
          contactId: contact.id,
          name: templateName,
          language: action.language ?? "en_US",
          flowToken: action.flowToken ?? "unused",
          flowActionData: action.flowActionData ?? action.flow_action_data,
        });
        return {
          type: action.type,
          ok: true,
          messageId: message.id,
          template: templateName,
          delivery: "template",
        };
      }

      const { message } = await sendFlowMessage({
        idempotencyKey: context.actionKey,
        organizationId,
        phoneNumberId: conversation.phoneNumberId,
        contactId: contact.id,
        flowId: action.flowId,
        flowName: action.flowName,
        flowCta: action.flowCta ?? "Open",
        flowToken: action.flowToken,
        flowAction: action.flowAction ?? "navigate",
        flowActionPayload: action.flowActionPayload,
        mode: action.mode ?? "published",
        headerText: action.headerText,
        bodyText: action.bodyText,
        footerText: action.footerText,
      });
      return { type: action.type, ok: true, messageId: message.id, delivery: "interactive" };
    }

    default:
      logger.warn("Unknown automation action", { type: action.type });
      return { type: action.type, ok: false, error: `unsupported action ${action.type}` };
  }
}

/** Load the organization name once per run for templating. */
export async function organizationName(organizationId) {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { name: true },
  });
  return organization?.name ?? null;
}
