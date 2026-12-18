import { Router, Response, NextFunction } from "express";
import { z } from "zod";
import { Organization } from "../../models/Organization";
import { AuthenticatedRequest, requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { publicUrl, removeUpload, uploadErrorMessage, uploadLogo } from "../../middleware/upload";
import { ApiError } from "../../utils/ApiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordActivity } from "../../utils/activityLog";

/**
 * Self-service branding for the organization the caller belongs to. Separate from the
 * super-admin organization routes because org admins manage only their own workspace.
 */
const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

const brandingSchema = z.object({
  brandColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Brand colour must be a hex value like #2563eb")
    .optional()
    .or(z.literal("")),
  logo: z.string().trim().url().optional().or(z.literal("")),
});

/** Multer errors (size/type) arrive as thrown errors — forward them as clean API errors. */
function handleUpload(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  uploadLogo(req, res, (err: unknown) => {
    if (err) {
      next(new ApiError(400, uploadErrorMessage(err)));
      return;
    }
    next();
  });
}

router.get(
  "/",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const org = await Organization.findById(req.orgId).lean();
    if (!org) throw new ApiError(404, "Organization not found");
    res.json({
      branding: {
        name: org.name,
        logo: org.logo ?? null,
        brandColor: (org.settings as { brandColor?: string } | undefined)?.brandColor ?? null,
      },
    });
  })
);

router.put(
  "/",
  requirePermission("settings", "update"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const body = brandingSchema.parse(req.body);
    const org = await Organization.findById(req.orgId);
    if (!org) throw new ApiError(404, "Organization not found");

    const prevColor = (org.settings as { brandColor?: string } | undefined)?.brandColor;

    if (body.logo !== undefined) org.logo = body.logo || undefined;
    if (body.brandColor !== undefined) {
      org.settings = { ...(org.settings as object), brandColor: body.brandColor || undefined };
      org.markModified("settings");
    }

    await org.save();

    if (body.brandColor !== undefined && body.brandColor !== prevColor) {
      await recordActivity({
        organization: req.orgId!,
        performedBy: req.auth!.userId,
        module: "settings",
        action: "branding_updated",
        entityId: req.orgId!,
        entityType: "Organization",
        summary: "Changed the organization's brand colour",
        oldData: { brandColor: prevColor },
        newData: { brandColor: body.brandColor },
      });
    }

    res.json({ branding: { name: org.name, logo: org.logo ?? null, brandColor: body.brandColor ?? null } });
  })
);

router.post(
  "/logo",
  requirePermission("settings", "update"),
  handleUpload,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
    if (!file) throw new ApiError(400, "No logo file was uploaded");

    const org = await Organization.findById(req.orgId);
    if (!org) throw new ApiError(404, "Organization not found");

    const previous = org.logo;
    org.logo = publicUrl("logos", file.filename);
    await org.save();
    removeUpload(previous);

    await recordActivity({
      organization: req.orgId!,
      performedBy: req.auth!.userId,
      module: "settings",
      action: "branding_updated",
      entityId: req.orgId!,
      entityType: "Organization",
      summary: "Uploaded a new organization logo",
    });

    res.status(201).json({ logo: org.logo });
  })
);

router.delete(
  "/logo",
  requirePermission("settings", "update"),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const org = await Organization.findById(req.orgId);
    if (!org) throw new ApiError(404, "Organization not found");

    removeUpload(org.logo);
    org.logo = undefined;
    await org.save();

    res.json({ message: "Logo removed" });
  })
);

export default router;
