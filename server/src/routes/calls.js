import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { env } from "../config/env.js";
import { UnauthorizedError } from "../lib/errors.js";
import { handleCallEvent } from "../services/calls/index.js";
import { asyncHandler, ok } from "../utils/http.js";

const digest = (value) => createHash("sha256").update(String(value ?? "")).digest();

/** The media service proves itself with the shared secret; no user session is involved. */
function requireMediaService(req, _res, next) {
  const secret = env.calls.mediaSecret;
  if (!secret || !timingSafeEqual(digest(req.get("authorization")), digest(`Bearer ${secret}`))) {
    throw new UnauthorizedError();
  }
  next();
}

const router = Router();
router.post(
  "/events",
  requireMediaService,
  asyncHandler(async (req, res) => ok(res, await handleCallEvent(req.body))),
);

export default router;
