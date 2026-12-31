import { prisma } from "../../db/prisma.js";
import { logger } from "../../lib/logger.js";
import { estimateCost } from "./prices.js";

/**
 * Write down one request made with our own AI key. A business that uses its own
 * key pays its provider itself, so nothing is recorded. Never throws: a missing
 * line here must not cost a customer their answer.
 */
export async function recordAiUsage({ config, kind, model, inputTokens = null, outputTokens = null }) {
  if (!config?.modelFixed || !config.organizationId) return;
  try {
    await prisma.aiUsage.create({
      data: {
        organizationId: config.organizationId,
        kind,
        model,
        inputTokens,
        outputTokens,
        cost: estimateCost({ model, inputTokens, outputTokens }),
      },
    });
  } catch (error) {
    logger.warn("Could not record AI usage", { kind, error: error.message });
  }
}
