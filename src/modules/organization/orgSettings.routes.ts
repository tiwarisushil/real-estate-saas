import { Router, Response } from "express";
import { requireAuth, AuthenticatedRequest } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { asyncHandler } from "../../utils/asyncHandler";
import { getSettings, updateOrgSettingsSchema, updateSettings } from "./orgSettings.service";
import { recordActivity, diff } from "../../utils/activityLog";

/**
 * Tenant-level operational settings. Separate from `organization.routes`, which is
 * platform administration and super-admin only — these are edited by an org's own admin.
 */
const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get(
  "/",
  requirePermission("settings", "view"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ settings: await getSettings(req.orgId!) });
  })
);

router.put(
  "/",
  requirePermission("settings", "update"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = updateOrgSettingsSchema.parse(req.body);
    const before = await getSettings(req.orgId!);
    const next = await updateSettings(req.orgId!, body);

    const changed = diff(before as unknown as Record<string, unknown>, body as Record<string, unknown>);
    if (changed) {
      await recordActivity({
        organization: req.orgId!,
        performedBy: req.auth!.userId,
        module: "settings",
        action: "updated",
        entityId: req.orgId!,
        entityType: "Organization",
        summary: `Updated organization settings (${Object.keys(changed.newData).join(", ")})`,
        oldData: changed.oldData,
        newData: changed.newData,
      });
    }

    res.json({ settings: next });
  })
);

export default router;
