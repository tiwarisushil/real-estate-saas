import { Router } from "express";
import { NextFunction, Response } from "express";
import { AuthenticatedRequest, requireAuth } from "../../middleware/auth";
import { publicUrl, removeUpload, uploadLogo } from "../../middleware/upload";
import { Organization } from "../../models/Organization";
import { ApiError } from "../../utils/ApiError";
import { asyncHandler } from "../../utils/asyncHandler";
import {
  createOrganization,
  deactivateOrganization,
  getOrganizationById,
  getPlatformStats,
  listOrganizations,
  updateAccess,
  updateOrganization,
} from "./organization.controller";

function requireSuperAdmin(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  if (!req.auth?.isSuperAdmin) {
    throw new ApiError(403, "Platform administrator access required");
  }
  next();
}

const router = Router();

router.use(requireAuth, requireSuperAdmin);

router.get("/", listOrganizations);
router.get("/platform-stats", getPlatformStats);
router.post("/", createOrganization);
router.get("/:id", getOrganizationById);
router.put("/:id", updateOrganization);
/** Active / suspended (read-only) / blocked. */
router.patch("/:id/access", updateAccess);
router.delete("/:id", deactivateOrganization);

/** Platform admins can set any organization's logo; org admins use /branding/logo for their own. */
router.post(
  "/:id/logo",
  (req, res, next) =>
    uploadLogo(req, res, (err: unknown) => {
      if (err) {
        const message =
          err instanceof ApiError
            ? err.message
            : (err as { code?: string }).code === "LIMIT_FILE_SIZE"
              ? "Logo must be 2 MB or smaller"
              : "Could not process the uploaded file";
        next(new ApiError(400, message));
        return;
      }
      next();
    }),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
    if (!file) throw new ApiError(400, "No logo file was uploaded");

    const org = await Organization.findById(req.params.id);
    if (!org) throw new ApiError(404, "Organization not found");

    const previous = org.logo;
    org.logo = publicUrl("logos", file.filename);
    await org.save();
    removeUpload(previous);

    res.status(201).json({ logo: org.logo });
  })
);

export default router;
