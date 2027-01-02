import { Router } from "express";
import {
  receiveWebhook,
  verifyWebhook,
} from "../../controllers/whatsappWebhookController.js";
import { answerForm } from "../../controllers/whatsappFormEndpointController.js";
import { webhookLimiter } from "../../middleware/rateLimits.js";
import { asyncHandler } from "../../utils/http.js";

const router = Router();

router.get("/", webhookLimiter, asyncHandler(verifyWebhook));
router.post("/", webhookLimiter, asyncHandler(receiveWebhook));
router.post("/forms/:accountId", webhookLimiter, asyncHandler(answerForm));

export default router;
