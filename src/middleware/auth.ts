import { NextFunction, Request, Response } from "express";
import { ApiError } from "../utils/ApiError";
import { verifyAccessToken } from "../utils/tokens";

export interface AuthenticatedRequest extends Request {
  auth?: {
    userId: string;
    orgId: string | null;
    roleId: string;
    isSuperAdmin: boolean;
  };
  /** Set by tenantContext: the organization the current request is scoped to (null only for a super admin acting platform-wide). */
  orgId?: string | null;
  /** Set by requirePermission when the matched permission carries conditions (e.g. ownOnly). Merge into service-layer queries. */
  permissionFilter?: Record<string, unknown>;
}

export function requireAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    throw new ApiError(401, "Missing or invalid Authorization header");
  }

  const token = header.slice("Bearer ".length);

  try {
    const payload = verifyAccessToken(token);
    req.auth = {
      userId: payload.sub,
      orgId: payload.orgId,
      roleId: payload.roleId,
      isSuperAdmin: payload.isSuperAdmin,
    };
    next();
  } catch {
    throw new ApiError(401, "Invalid or expired access token");
  }
}
