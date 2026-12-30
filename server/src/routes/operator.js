import { Router } from "express";
import * as operator from "../controllers/operatorController.js";
import { requireAuth, requireOperator } from "../middleware/auth.js";
import { aiTestLimiter } from "../middleware/rateLimits.js";
import { asyncHandler } from "../utils/http.js";

const router = Router();

router.use(asyncHandler(requireAuth), requireOperator);

router.get("/clients", asyncHandler(operator.clients));
router.get("/clients/:id", asyncHandler(operator.client));
router.patch("/clients/:id", asyncHandler(operator.update));
router.post("/clients/:id/payments", asyncHandler(operator.addPayment));
router.delete("/clients/:id/payments/:paymentId", asyncHandler(operator.removePayment));
router.post("/clients/:id/credits", asyncHandler(operator.credits));
router.patch("/clients/:id/users/:userId", asyncHandler(operator.updateUser));

router.get("/payment-requests", asyncHandler(operator.paymentRequests));
router.get("/payment-requests/count", asyncHandler(operator.paymentRequestCount));
router.post("/payment-requests/:id/approve", asyncHandler(operator.approveRequest));
router.post("/payment-requests/:id/reject", asyncHandler(operator.rejectRequest));

router.get("/platform", asyncHandler(operator.platform));
router.patch("/platform", asyncHandler(operator.updatePlatform));
router.patch("/plans/:name", asyncHandler(operator.updatePlan));
router.post("/operators", asyncHandler(operator.setOperator));
router.post("/test-ai", aiTestLimiter, asyncHandler(operator.testAi));

export default router;
