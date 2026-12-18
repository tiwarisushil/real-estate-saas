import { Router } from "express";
import { login, logout, me, refresh, register, changePassword } from "./auth.controller";
import { requireAuth } from "../../middleware/auth";
import { rateLimit } from "../../middleware/rateLimit";

const router = Router();

/*
 * Registration creates an organization and a user from an unauthenticated request, so it is
 * the one endpoint where a loop costs us real rows. Login is throttled too, more loosely,
 * because it is the obvious place to try a password list.
 */
router.post(
  "/register",
  rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: "Too many sign-ups from this network. Try again in an hour.",
  }),
  register
);
router.post(
  "/login",
  rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: "Too many sign-in attempts. Try again shortly." }),
  login
);
router.post("/refresh", refresh);
router.post("/logout", logout);
router.get("/me", requireAuth, me);
router.post("/change-password", requireAuth, changePassword);

export default router;
