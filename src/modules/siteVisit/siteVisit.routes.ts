import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { runUpload, uploadMedia } from "../../middleware/upload";
import {
  addVisitPhotos,
  createSiteVisit,
  getSiteVisitById,
  listSiteVisits,
  removeVisitPhoto,
  transition,
  updateSiteVisit,
  visitSummary,
} from "./siteVisit.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("site_visits", "read"), listSiteVisits);
router.get("/summary", requirePermission("site_visits", "read"), visitSummary);
router.post("/", requirePermission("site_visits", "create"), createSiteVisit);
router.get("/:id", requirePermission("site_visits", "read"), getSiteVisitById);
router.put("/:id", requirePermission("site_visits", "update"), updateSiteVisit);

/**
 * One endpoint for every status move. Completing and cancelling carry their own
 * permissions, so the gate is chosen from the transition being requested rather than
 * lumping them all under "update".
 */
router.patch(
  "/:id/status",
  (req, res, next) => {
    const status = (req.body as { status?: string } | undefined)?.status;
    if (status === "completed") return requirePermission("site_visits", "complete")(req, res, next);
    if (status === "cancelled" || status === "no_show") {
      return requirePermission("site_visits", "cancel")(req, res, next);
    }
    return requirePermission("site_visits", "update")(req, res, next);
  },
  transition
);

/**
 * Visit photos — who turned up, who they came with, the unit they were shown.
 *
 * Gated on `complete` rather than `update`: a sales executive is the person actually at the
 * site taking the photo, and that role can complete a visit without being able to edit its
 * details.
 */
router.post(
  "/:id/photos",
  requirePermission("site_visits", "complete"),
  runUpload(uploadMedia),
  addVisitPhotos
);
router.delete("/:id/photos", requirePermission("site_visits", "complete"), removeVisitPhoto);

export default router;
