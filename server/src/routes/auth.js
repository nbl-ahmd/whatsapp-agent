import { Router } from "express";
import {
  forgotPassword,
  me,
  register,
  resetPassword,
  sendVerification,
  signIn,
  updatePassword,
  verifyEmail,
} from "../controllers/authController.js";
import { requireAuth } from "../middleware/auth.js";
import { authLimiter } from "../middleware/rateLimits.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.post("/register", authLimiter, asyncHandler(register));
router.post("/login", authLimiter, asyncHandler(signIn));
router.post("/forgot-password", authLimiter, asyncHandler(forgotPassword));
router.post("/reset-password", authLimiter, asyncHandler(resetPassword));
router.post("/verify-email", authLimiter, asyncHandler(verifyEmail));
router.post("/verify-email/send", asyncHandler(requireAuth), asyncHandler(sendVerification));
router.get("/me", asyncHandler(requireAuth), asyncHandler(me));
router.post("/password", asyncHandler(requireAuth), asyncHandler(updatePassword));

export default router;
