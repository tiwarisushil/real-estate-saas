import { NextFunction, Response } from "express";
import { Types } from "mongoose";
import * as cache from "../cache";
import { Role } from "../models/Role";
import { PermissionDocument } from "../models/Permission";
import { ApiError } from "../utils/ApiError";
import { AuthenticatedRequest } from "./auth";
import { PermissionModule } from "../config/permissionMatrix";

interface CachedPermission {
  module: string;
  action: string;
  conditions: Record<string, unknown> | null;
}

const ROLE_PERMS_PREFIX = "role_perms:";
const ROLE_PERMS_TTL_SECONDS = 300;

export async function getRolePermissions(roleId: string): Promise<CachedPermission[]> {
  const cacheKey = `${ROLE_PERMS_PREFIX}${roleId}`;
  const cached = await cache.get<CachedPermission[]>(cacheKey);
  if (cached) return cached;

  const role = await Role.findById(roleId).populate<{
    permissions: Array<{ permission: PermissionDocument; conditions: Record<string, unknown> | null }>;
  }>("permissions.permission");

  const permissions: CachedPermission[] = role
    ? role.permissions
        .filter((p) => p.permission)
        .map((p) => ({ module: p.permission.module, action: p.permission.action, conditions: p.conditions }))
    : [];

  await cache.set(cacheKey, permissions, ROLE_PERMS_TTL_SECONDS);
  return permissions;
}

export async function invalidateRolePermissions(roleId: string): Promise<void> {
  await cache.del(`${ROLE_PERMS_PREFIX}${roleId}`);
}

/**
 * How much lead data this user may see, independent of which permission guarded the route.
 * A sales exec holds leads:read_own with { ownOnly: true }, so dashboards and lists alike
 * must filter to their own leads — not just the routes whose guard happens to carry the condition.
 */
async function isOwnOnly(req: AuthenticatedRequest): Promise<boolean> {
  const permissions = await getRolePermissions(req.auth!.roleId);
  const readAll = permissions.find((p) => p.module === "leads" && p.action === "read");
  if (readAll && !readAll.conditions?.ownOnly) return false;
  const readOwn = permissions.find((p) => p.module === "leads" && p.action === "read_own");
  return Boolean(readOwn || readAll?.conditions?.ownOnly);
}

/**
 * Which leads this user may *see*, independent of which permission guarded the route.
 *
 * Own means assigned to them or created by them. The second half matters after a
 * reassignment: a sales executive who entered a lead and then watched it disappear entirely
 * cannot tell whether it was handed to a colleague or deleted, and loses the ability to see
 * how their own work turned out. What they may still *do* to it is a separate, narrower
 * question — see `resolveLeadWriteScope`.
 */
export async function resolveLeadScope(req: AuthenticatedRequest): Promise<Record<string, unknown>> {
  if (!req.auth || req.auth.isSuperAdmin) return {};
  if (!(await isOwnOnly(req))) return {};

  // ObjectId, not string — aggregation $match does not cast the way find() does.
  const me = new Types.ObjectId(req.auth.userId);
  return { $or: [{ assignedTo: me }, { createdBy: me }] };
}

/**
 * Which leads this user may *change*. Assignment only — creating a lead does not keep any
 * hold on it.
 *
 * Deliberately narrower than the read scope. Once a lead is reassigned it belongs to whoever
 * holds it now: the person who first entered it can still watch, but editing, moving its
 * stage or logging a call against it would be two people working one lead with neither
 * knowing about the other.
 */
export async function resolveLeadWriteScope(req: AuthenticatedRequest): Promise<Record<string, unknown>> {
  if (!req.auth || req.auth.isSuperAdmin) return {};
  if (!(await isOwnOnly(req))) return {};
  return { assignedTo: new Types.ObjectId(req.auth.userId) };
}

/**
 * Does this caller hold one specific permission? For decisions a route guard can't make
 * because they depend on the record being acted on — reassigning a lead needs
 * `leads:reassign` only when the lead already belongs to somebody.
 */
export async function holdsPermission(
  req: AuthenticatedRequest,
  module: PermissionModule,
  action: string
): Promise<boolean> {
  if (!req.auth) return false;
  if (req.auth.isSuperAdmin) return true;
  const permissions = await getRolePermissions(req.auth.roleId);
  return permissions.some((p) => p.module === module && p.action === action);
}

/** Express 4 doesn't catch throws from async middleware — forward to next() instead. */
export function requirePermission(module: PermissionModule, action: string) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    void (async () => {
      if (!req.auth) {
        throw new ApiError(401, "Not authenticated");
      }

      if (req.auth.isSuperAdmin) return;

      const permissions = await getRolePermissions(req.auth.roleId);
      const match = permissions.find((p) => p.module === module && p.action === action);

      if (!match) {
        throw new ApiError(403, `Missing required permission: ${module}:${action}`);
      }

      if (match.conditions?.ownOnly) {
        req.permissionFilter = { ...req.permissionFilter, assignedTo: req.auth.userId };
      }
      if (match.conditions?.projectIds) {
        req.permissionFilter = { ...req.permissionFilter, project: { $in: match.conditions.projectIds } };
      }
    })().then(
      () => next(),
      (err) => next(err)
    );
  };
}

/** Passes if the user holds ANY of the given actions on a module (e.g. leads:read OR leads:read_own). */
export function requireAnyPermission(module: PermissionModule, actions: string[]) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    void (async () => {
      if (!req.auth) {
        throw new ApiError(401, "Not authenticated");
      }

      if (req.auth.isSuperAdmin) return;

      const permissions = await getRolePermissions(req.auth.roleId);
      const match = permissions.find((p) => p.module === module && actions.includes(p.action));

      if (!match) {
        throw new ApiError(403, `Missing required permission: ${module}:${actions.join("|")}`);
      }

      if (match.conditions?.ownOnly) {
        req.permissionFilter = { ...req.permissionFilter, assignedTo: req.auth.userId };
      }
    })().then(
      () => next(),
      (err) => next(err)
    );
  };
}
