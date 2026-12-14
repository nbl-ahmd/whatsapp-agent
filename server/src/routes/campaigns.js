import { Router } from "express";
import * as campaigns from "../controllers/campaignsController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();
const admin = requireRole(...ADMIN_ROLES);

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(campaigns.index));
router.post("/", admin, asyncHandler(campaigns.create));
router.post("/:id/send", admin, asyncHandler(campaigns.start));
router.post("/:id/schedule", admin, asyncHandler(campaigns.schedule));
router.post("/:id/cancel", admin, asyncHandler(campaigns.cancel));

export default router;
