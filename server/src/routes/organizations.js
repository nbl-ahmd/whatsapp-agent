import { Router } from "express";
import * as organizations from "../controllers/organizationsController.js";
import * as users from "../controllers/usersController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { paymentReportLimiter } from "../middleware/rateLimits.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(organizations.show));
router.patch("/", requireRole(...ADMIN_ROLES), asyncHandler(organizations.update));

router.get("/onboarding", asyncHandler(organizations.onboarding));
router.patch("/onboarding", requireRole(...ADMIN_ROLES), asyncHandler(organizations.updateOnboarding));
router.post("/managed-request", requireRole(...ADMIN_ROLES), asyncHandler(organizations.requestManaged));
router.post("/ai-request", requireRole(...ADMIN_ROLES), asyncHandler(organizations.requestAi));

router.get("/billing", requireRole(...ADMIN_ROLES), asyncHandler(organizations.billing));
router.post("/billing/requests", requireRole(...ADMIN_ROLES), paymentReportLimiter, asyncHandler(organizations.reportPayment));
router.delete("/billing/requests/:id", requireRole(...ADMIN_ROLES), asyncHandler(organizations.cancelPayment));

router.get("/users", asyncHandler(users.index));
router.post("/users", requireRole(...ADMIN_ROLES), asyncHandler(users.create));
router.patch("/users/:id", requireRole(...ADMIN_ROLES), asyncHandler(users.update));

export default router;
