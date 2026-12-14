import { Router } from "express";
import * as otp from "../controllers/otpController.js";
import { optionalAuth } from "../middleware/auth.js";
import { messageLimiter } from "../middleware/rateLimits.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

// For your own sign-in and checkout flows: a session or an organization API key.
router.post("/send", optionalAuth, messageLimiter, asyncHandler(otp.send));
router.post("/verify", optionalAuth, messageLimiter, asyncHandler(otp.verify));

export default router;
