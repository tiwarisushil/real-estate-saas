import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requireAnyPermission, requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { createStatus, deleteStatus, listStatuses, reorderStatuses, updateStatus } from "./leadStatus.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

// Anyone who can see any lead needs the status list to render one — a telecaller holding
// only leads:read_own included. Editing the pipeline is a separate, narrower permission.
router.get("/", requireAnyPermission("leads", ["read", "read_own"]), listStatuses);
router.post("/", requirePermission("lead_statuses", "manage"), createStatus);
router.put("/reorder", requirePermission("lead_statuses", "manage"), reorderStatuses);
router.put("/:id", requirePermission("lead_statuses", "manage"), updateStatus);
router.delete("/:id", requirePermission("lead_statuses", "manage"), deleteStatus);

export default router;
