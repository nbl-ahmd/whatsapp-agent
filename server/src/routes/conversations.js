import { Router } from "express";
import * as conversations from "../controllers/conversationsController.js";
import { requireAuth } from "../middleware/auth.js";
import { replyLimiter, uploadLimiter } from "../middleware/rateLimits.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

// A refused file is still arriving. Let the rest run off instead of hanging up,
// or the browser reports a lost connection and the person never sees why.
router.post("/:id/attachments", (req, res, next) => {
  res.once("finish", () => req.resume());
  next();
});

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(conversations.index));
router.get("/waiting", asyncHandler(conversations.waiting));
router.get("/:id", asyncHandler(conversations.show));
router.get("/:id/messages", asyncHandler(conversations.messages));
router.post("/:id/messages", replyLimiter, asyncHandler(conversations.reply));
router.post("/:id/attachments", uploadLimiter, asyncHandler(conversations.attach));
router.post("/:id/mode", asyncHandler(conversations.updateMode));
router.post("/:id/status", asyncHandler(conversations.updateStatus));
router.post("/:id/assign", asyncHandler(conversations.assign));
router.post("/:id/read", asyncHandler(conversations.read));

export default router;
