import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { replyLimiter } from "../middleware/rateLimits.js";
import { ForbiddenError } from "../lib/errors.js";
import { addDevice, pushPublicKey, removeDevice, sendTestNotification } from "../services/push/index.js";
import { asyncHandler, ok } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth));
// A device belongs to a person, so an API key cannot have one.
router.use((req, res, next) => next(req.auth.userId ? undefined : new ForbiddenError("Sign in to use notifications")));

router.get("/key", (req, res) => ok(res, { publicKey: pushPublicKey() }));
router.post(
  "/devices",
  replyLimiter,
  asyncHandler(async (req, res) => {
    await addDevice({ userId: req.auth.userId, subscription: req.body });
    return ok(res, { on: true });
  }),
);
router.post(
  "/devices/remove",
  asyncHandler(async (req, res) => ok(res, { removed: await removeDevice({ userId: req.auth.userId, endpoint: req.body?.endpoint }) })),
);
router.post(
  "/test",
  replyLimiter,
  asyncHandler(async (req, res) => ok(res, { delivered: await sendTestNotification({ userId: req.auth.userId }) })),
);

export default router;
