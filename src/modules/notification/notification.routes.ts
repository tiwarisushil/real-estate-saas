import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { listNotifications, markRead, unreadCount } from "./notification.controller";

const router = Router();

/*
 * No `requirePermission`. These endpoints only ever return rows addressed to the caller, so
 * the authorization is the identity itself — adding a module permission would mean a role
 * could be configured in a way that stops someone reading their own bell.
 */
router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", listNotifications);
router.get("/count", unreadCount);
router.post("/read", markRead);

export default router;
