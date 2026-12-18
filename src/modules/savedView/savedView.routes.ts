import { Router, Response } from "express";
import { requireAuth, AuthenticatedRequest } from "../../middleware/auth";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { asyncHandler } from "../../utils/asyncHandler";
import * as savedViewService from "./savedView.service";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

// No extra permission: a saved view is just a bookmark of filters the user could already
// apply by hand, and it can only ever return records they're allowed to see.
router.get(
  "/",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { entity } = savedViewService.entityQuerySchema.parse(req.query);
    res.json({ views: await savedViewService.listViews(req.orgId!, req.auth!.userId, entity) });
  })
);

router.post(
  "/",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = savedViewService.createSavedViewSchema.parse(req.body);
    const view = await savedViewService.createView(req.orgId!, req.auth!.userId, body);
    res.status(201).json({ view });
  })
);

router.put(
  "/:id",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = savedViewService.updateSavedViewSchema.parse(req.body);
    const view = await savedViewService.updateView(req.orgId!, req.auth!.userId, req.params.id, body);
    res.json({ view });
  })
);

router.delete(
  "/:id",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    await savedViewService.deleteView(req.orgId!, req.auth!.userId, req.params.id);
    res.json({ message: "View deleted" });
  })
);

export default router;
