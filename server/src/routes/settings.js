import { Router } from "express";
import * as settings from "../controllers/settingsController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { aiTestLimiter } from "../middleware/rateLimits.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(settings.show));
router.get("/api-keys", requireRole(...ADMIN_ROLES), asyncHandler(settings.apiKeys));
router.post("/api-keys", requireRole(...ADMIN_ROLES), asyncHandler(settings.addApiKey));
router.delete("/api-keys/:id", requireRole(...ADMIN_ROLES), asyncHandler(settings.removeApiKey));
router.patch("/", requireRole(...ADMIN_ROLES), asyncHandler(settings.update));
router.post("/test-ai", requireRole(...ADMIN_ROLES), aiTestLimiter, asyncHandler(settings.testAi));

export default router;
