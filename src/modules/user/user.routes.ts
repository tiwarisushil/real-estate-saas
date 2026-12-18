import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import {
  createUser,
  deleteUser,
  getUserById,
  listUsers,
  setUserPassword,
  transferLeads,
  updateUser,
  userWorkload,
} from "./user.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("users", "read"), listUsers);
router.post("/", requirePermission("users", "create"), createUser);
router.get("/:id", requirePermission("users", "read"), getUserById);
router.get("/:id/workload", requirePermission("users", "read"), userWorkload);

/**
 * Setting a colleague's password. Guarded by users:update — being able to manage staff is
 * what a password reset is. Super admins reach any org's staff the usual way, through the
 * X-Org-Id header.
 */
router.put("/:id/password", requirePermission("users", "update"), setUserPassword);

/**
 * Moving somebody's book is a mass reassignment however it is triggered, so it needs the
 * lead permission as well as the user one — being able to edit staff is not by itself
 * permission to take a colleague's leads away.
 */
router.post(
  "/:id/transfer-leads",
  requirePermission("users", "update"),
  requirePermission("leads", "reassign"),
  transferLeads
);

router.put(
  "/:id",
  requirePermission("users", "update"),
  (req, res, next) => {
    // Disabling an account can carry a transfer with it — same rule as the endpoint above.
    const body = req.body as { transferTo?: unknown; unassignLeads?: unknown } | undefined;
    if (body?.transferTo !== undefined || body?.unassignLeads === true) {
      return requirePermission("leads", "reassign")(req, res, next);
    }
    return next();
  },
  updateUser
);
router.delete("/:id", requirePermission("users", "delete"), deleteUser);

export default router;
