import { Router } from "express";
import * as bookings from "../controllers/bookingsController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(bookings.index));
router.get("/settings", asyncHandler(bookings.settings));
router.patch("/settings", requireRole(...ADMIN_ROLES), asyncHandler(bookings.updateSettings));
router.post("/:id/confirm", asyncHandler(bookings.confirm));
router.post("/:id/cancel", asyncHandler(bookings.cancel));

export default router;
