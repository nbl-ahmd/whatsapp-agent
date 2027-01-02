import { Router } from "express";
import * as presets from "../controllers/presetsController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));
router.get("/", asyncHandler(presets.index));
router.post("/:key", requireRole(...ADMIN_ROLES), asyncHandler(presets.apply));

export default router;
