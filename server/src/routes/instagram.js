import { Router } from "express";
import * as instagram from "../controllers/instagramController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();
const admin = requireRole(...ADMIN_ROLES);

router.use(asyncHandler(requireAuth));

router.get("/accounts", asyncHandler(instagram.index));
router.post("/connect", admin, asyncHandler(instagram.connect));
router.post("/complete", admin, asyncHandler(instagram.complete));
router.delete("/accounts/:id", admin, asyncHandler(instagram.disconnect));

export default router;
