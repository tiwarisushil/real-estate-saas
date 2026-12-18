import { NextFunction, Response } from "express";
import * as cache from "../cache";
import { Organization, effectiveAccess, type EffectiveAccess } from "../models/Organization";
import { ApiError } from "../utils/ApiError";
import { AuthenticatedRequest } from "./auth";

const PREFIX = "org_access:";
/**
 * Short enough that blocking an organization takes effect within seconds, long enough that
 * a busy tenant isn't re-reading the same document on every request.
 */
const TTL_SECONDS = 30;

/** Methods that only read. Everything else is a change, and a suspended org may not make one. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function getOrgAccess(orgId: string): Promise<EffectiveAccess | null> {
  const key = `${PREFIX}${orgId}`;
  const cached = await cache.get<EffectiveAccess>(key);
  if (cached) return cached;

  const org = await Organization.findById(orgId)
    .select("access accessReason")
    .lean();
  if (!org) return null;

  const result = effectiveAccess(org);
  await cache.set(key, result, TTL_SECONDS);
  return result;
}

/** Called whenever an organization's access or billing period changes. */
export async function invalidateOrgAccess(orgId: string): Promise<void> {
  await cache.del(`${PREFIX}${orgId}`);
}

/**
 * Enforces the tenant's access state on every org-scoped request.
 *
 * Before this existed the platform's block switch wrote a boolean and nothing read it — an
 * organization could be switched off and its whole staff carried on working. The check
 * belongs here, in the middleware every module router already runs, rather than in each
 * service, because a single route added later without the guard would silently reopen it.
 *
 * Super admins pass through: they are the ones who need to look at a blocked tenant, and
 * platform routes are how a block gets lifted.
 */
export function orgAccessGuard(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
  void (async () => {
    if (!req.auth || req.auth.isSuperAdmin || !req.orgId) return;

    const state = await getOrgAccess(req.orgId);
    if (!state) return;

    if (state.access === "blocked") {
      throw new ApiError(
        403,
        state.reason
          ? `This account has been blocked. ${state.reason}`
          : "This account has been blocked. Please contact support.",
        { orgAccess: "blocked", reason: state.reason }
      );
    }

    if (state.access === "suspended" && !READ_METHODS.has(req.method)) {
      throw new ApiError(
        402,
        state.reason
          ? `This account is read-only. ${state.reason}`
          : "This account is read-only and cannot make changes right now.",
        { orgAccess: "suspended", reason: state.reason }
      );
    }
  })().then(
    () => next(),
    (err) => next(err)
  );
}
