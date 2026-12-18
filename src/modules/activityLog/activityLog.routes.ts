import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { listActivity } from "./activityLog.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);
router.get("/", requirePermission("activity_logs", "view"), listActivity);

export default router;
