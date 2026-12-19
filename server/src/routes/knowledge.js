import { Router } from "express";
import * as knowledge from "../controllers/knowledgeController.js";
import { ADMIN_ROLES, requireAuth, requireRole } from "../middleware/auth.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));

router.get("/", asyncHandler(knowledge.index));
router.post("/", requireRole(...ADMIN_ROLES), asyncHandler(knowledge.create));
router.post("/starter", requireRole(...ADMIN_ROLES), asyncHandler(knowledge.starter));
router.patch("/:id", requireRole(...ADMIN_ROLES), asyncHandler(knowledge.update));
router.delete("/:id", requireRole(...ADMIN_ROLES), asyncHandler(knowledge.remove));

export default router;
