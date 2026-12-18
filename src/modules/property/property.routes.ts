import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import {
  changeStatus,
  createBulk,
  createFloorPlan,
  createProperty,
  deleteProperty,
  getPropertyById,
  inventorySummary,
  listActivity,
  listProperties,
  previewBulk,
  previewFloorPlan,
  restoreProperty,
  updateProperty,
} from "./property.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("properties", "read"), listProperties);
router.get("/inventory-summary", requirePermission("properties", "read"), inventorySummary);
router.post("/", requirePermission("properties", "create"), createProperty);

// Bulk generation from a first/last unit number. Preview is read-only so it needs no
// stronger permission than reading inventory; the write behind it does.
router.post("/bulk/preview", requirePermission("properties", "read"), previewBulk);
router.post("/bulk", requirePermission("properties", "bulk_import"), createBulk);

/**
 * Laying out a whole tower from its floor mix. Same permission as any other bulk write —
 * it creates the same rows, just from a different description of them.
 */
router.post("/floor-plan/preview", requirePermission("properties", "read"), previewFloorPlan);
router.post("/floor-plan", requirePermission("properties", "bulk_import"), createFloorPlan);

router.get("/:id", requirePermission("properties", "read"), getPropertyById);
router.get("/:id/activity", requirePermission("properties", "read"), listActivity);
router.put("/:id", requirePermission("properties", "update"), updateProperty);
router.patch("/:id/status", requirePermission("properties", "change_status"), changeStatus);
// Soft delete — the unit moves to the recycle bin and can be restored from there.
router.delete("/:id", requirePermission("properties", "delete"), deleteProperty);
router.post("/:id/restore", requirePermission("properties", "delete"), restoreProperty);

export default router;
