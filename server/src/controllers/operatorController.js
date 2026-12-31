import * as operator from "../services/operator/index.js";
import { ok } from "../utils/http.js";

const target = (req) => ({ organizationId: req.params.id, data: req.body ?? {}, req });

export const clients = async (_req, res) => ok(res, await operator.listClients());
export const client = async (req, res) => ok(res, await operator.getClient(target(req)));
export const update = async (req, res) => ok(res, await operator.updateClient(target(req)));
export const addPayment = async (req, res) => ok(res, await operator.addPayment(target(req)));
export const removePayment = async (req, res) =>
  ok(res, await operator.removePayment({ ...target(req), paymentId: req.params.paymentId }));
export const credits = async (req, res) => ok(res, await operator.adjustCredits(target(req)));
export const updateUser = async (req, res) =>
  ok(res, await operator.updateClientUser({ ...target(req), userId: req.params.userId }));

export const platform = async (_req, res) => ok(res, await operator.getPlatform());
export const updatePlatform = async (req, res) => ok(res, await operator.updatePlatform({ data: req.body ?? {}, req }));
export const updatePlan = async (req, res) =>
  ok(res, await operator.updatePlan({ name: req.params.name, data: req.body ?? {}, req }));
export const setOperator = async (req, res) =>
  ok(res, await operator.setOperator({ email: req.body?.email, isOperator: req.body?.isOperator === true, req }));
export const testAi = async (_req, res) => ok(res, await operator.testPlatformAi());

export const paymentRequests = async (_req, res) => ok(res, await operator.getPaymentRequests());
export const paymentRequestCount = async (_req, res) => ok(res, await operator.getWaitingCount());
export const approveRequest = async (req, res) => ok(res, await operator.approveRequest({ id: req.params.id, data: req.body ?? {}, req }));
export const rejectRequest = async (req, res) => ok(res, await operator.rejectRequest({ id: req.params.id, data: req.body ?? {}, req }));
