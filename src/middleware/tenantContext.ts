import { NextFunction, Response } from "express";
import { ApiError } from "../utils/ApiError";
import { AuthenticatedRequest } from "./auth";
import { orgAccessGuard } from "./orgAccess";

/**
 * Injects req.orgId. Regular users are always scoped to their own organization. A super admin can
 * act platform-wide (orgId stays null) or target one org via ?orgId=... / X-Org-Id.
 */
export function tenantContext(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  if (!req.auth) {
    throw new ApiError(401, "Not authenticated");
  }

  if (req.auth.isSuperAdmin) {
    const requested = (req.query.orgId as string | undefined) || (req.headers["x-org-id"] as string | undefined);
    req.orgId = requested || null;
  } else {
    req.orgId = req.auth.orgId;
  }

  next();
}

/**
 * For routes that must operate within a specific org (i.e. everything except platform-level
 * org management).
 *
 * The tenant's access state is checked here rather than as a separate middleware because
 * every org-scoped router already runs this one — a new module added later gets the block
 * and read-only rules for free instead of quietly escaping them.
 */
export function requireOrgContext(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.orgId) {
    throw new ApiError(400, "This action requires an organization context");
  }
  orgAccessGuard(req, res, next);
}
