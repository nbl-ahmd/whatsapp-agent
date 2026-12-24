import { Router } from "express";
import * as channels from "../controllers/channelsController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(channels.index));
router.patch("/:channel", requireRole(...ADMIN_ROLES), asyncHandler(channels.update));

export default router;
