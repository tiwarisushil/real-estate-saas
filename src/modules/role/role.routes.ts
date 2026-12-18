import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import {
  createRole,
  deleteRole,
  getRoleById,
  listPermissions,
  listRoles,
  updateRole,
  updateRolePermissions,
} from "./role.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/permissions", requirePermission("roles", "read"), listPermissions);
router.get("/", requirePermission("roles", "read"), listRoles);
router.post("/", requirePermission("roles", "create"), createRole);
router.get("/:id", requirePermission("roles", "read"), getRoleById);
router.put("/:id", requirePermission("roles", "update"), updateRole);
router.put("/:id/permissions", requirePermission("roles", "assign_permissions"), updateRolePermissions);
router.delete("/:id", requirePermission("roles", "delete"), deleteRole);

export default router;
