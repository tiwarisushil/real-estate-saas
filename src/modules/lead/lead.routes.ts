import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requireAnyPermission, requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { runUpload, uploadCsv } from "../../middleware/upload";
import {
  assignLead,
  bulkAction,
  changeStatus,
  convertLead,
  createActivity,
  createLead,
  deleteLead,
  findDuplicates,
  getLeadById,
  getPipeline,
  exportLeads,
  importLeads,
  inspectImport,
  listActivities,
  listAssignments,
  listLeads,
  restoreLead,
  undoAssignment,
  updateLead,
} from "./lead.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

// read_own holders (sales execs, telecallers) reach the same endpoints; the service
// layer narrows results via resolveLeadScope.
const canRead = requireAnyPermission("leads", ["read", "read_own"]);

router.get("/", canRead, listLeads);
router.get("/pipeline", canRead, getPipeline);
router.get("/duplicates", canRead, findDuplicates);
router.get("/export", requirePermission("leads", "export"), exportLeads);

/**
 * Import runs in two passes against the same endpoint shape: the file is uploaded once to
 * read its headers, then sent with a mapping — first as a dry run that reports what would
 * happen, then for real. Nothing is stored between passes, so a half-finished import leaves
 * nothing behind.
 */
router.post(
  "/import/inspect",
  requirePermission("leads", "import"),
  runUpload(uploadCsv),
  inspectImport
);
router.post("/import", requirePermission("leads", "import"), runUpload(uploadCsv), importLeads);

/**
 * One endpoint for every bulk action. `bulk_update` is the gate to act on many leads at
 * once; the destructive and ownership-changing branches additionally need the permission
 * their single-lead equivalent needs, checked here rather than inside the service.
 */
router.post(
  "/bulk",
  requirePermission("leads", "bulk_update"),
  (req, res, next) => {
    const action = (req.body as { action?: string } | undefined)?.action;
    if (action === "delete") return requirePermission("leads", "delete")(req, res, next);
    // Both ownership actions need at least one of the two; which one was actually
    // required depends on whether the selected leads already have owners, and only the
    // service can see that.
    if (action === "assign" || action === "unassign") {
      return requireAnyPermission("leads", ["assign", "reassign"])(req, res, next);
    }
    return next();
  },
  bulkAction
);
router.post("/", requirePermission("leads", "create"), createLead);
router.get("/:id", canRead, getLeadById);
router.put("/:id", requirePermission("leads", "update"), updateLead);
router.patch("/:id/status", requirePermission("leads", "update"), changeStatus);
router.patch("/:id/assign", requireAnyPermission("leads", ["assign", "reassign"]), assignLead);
// The permission that finally does something: until now `leads:convert` was granted and never checked.
router.post("/:id/convert", requirePermission("leads", "convert"), convertLead);
router.get("/:id/assignments", canRead, listAssignments);
/** Puts a whole bulk reassign or exit transfer back. Reversing is itself a reassignment. */
router.post("/assignments/:batchId/undo", requirePermission("leads", "reassign"), undoAssignment);
// Soft delete — the lead moves to the recycle bin and keeps its timeline.
router.delete("/:id", requirePermission("leads", "delete"), deleteLead);
router.post("/:id/restore", requirePermission("leads", "delete"), restoreLead);

router.get("/:leadId/activities", canRead, listActivities);
router.post("/:leadId/activities", requirePermission("leads", "update"), createActivity);

export default router;
