import { z } from "zod";
import { Permission } from "../../models/Permission";
import { Role } from "../../models/Role";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import { slugify } from "../../utils/slugify";
import { invalidateRolePermissions } from "../../middleware/permission";
import { createRoleSchema, updateRolePermissionsSchema, updateRoleSchema } from "./role.validation";
import { recordActivity } from "../../utils/activityLog";

/** Roles visible to an org: its own custom roles plus the shared system roles. */
const visibleTo = (orgId: string) => ({ $or: [{ organization: orgId }, { organization: null }] });

export async function listPermissions() {
  const permissions = await Permission.find().sort({ module: 1, action: 1 }).lean();
  const grouped = new Map<string, Array<{ _id: string; action: string; description?: string }>>();
  for (const p of permissions) {
    const list = grouped.get(p.module) ?? [];
    list.push({ _id: p._id.toString(), action: p.action, description: p.description ?? undefined });
    grouped.set(p.module, list);
  }
  return Array.from(grouped.entries()).map(([module, actions]) => ({ module, actions }));
}

export async function listRoles(orgId: string) {
  const roles = await Role.find(visibleTo(orgId)).populate("permissions.permission").sort({ isSystem: -1, createdAt: 1 });
  const counts = await User.aggregate([
    { $match: { organization: { $exists: true } } },
    { $group: { _id: "$role", count: { $sum: 1 } } },
  ]);
  const countByRole = new Map(counts.map((c) => [c._id?.toString(), c.count]));

  return roles.map((role) => ({
    _id: role._id,
    name: role.name,
    slug: role.slug,
    description: role.description,
    isSystem: role.isSystem,
    isActive: role.isActive,
    organization: role.organization,
    permissions: role.permissions,
    userCount: countByRole.get(role._id.toString()) ?? 0,
  }));
}

export async function getRoleById(orgId: string, id: string) {
  const role = await Role.findOne({ _id: id, ...visibleTo(orgId) }).populate("permissions.permission");
  if (!role) {
    throw new ApiError(404, "Role not found");
  }
  return role;
}

async function assertPermissionsExist(assignments: Array<{ permission: string }>) {
  if (assignments.length === 0) return;
  const ids = assignments.map((a) => a.permission);
  const found = await Permission.countDocuments({ _id: { $in: ids } });
  if (found !== new Set(ids).size) {
    throw new ApiError(400, "One or more permissions do not exist");
  }
}

export async function createRole(orgId: string, performedBy: string, body: z.infer<typeof createRoleSchema>) {
  const slug = slugify(body.name);
  const existing = await Role.findOne({ organization: orgId, slug });
  if (existing) {
    throw new ApiError(409, "A role with this name already exists");
  }

  await assertPermissionsExist(body.permissions);

  const role = await Role.create({
    organization: orgId,
    name: body.name,
    slug,
    description: body.description,
    isSystem: false,
    permissions: body.permissions.map((p) => ({ permission: p.permission, conditions: p.conditions ?? null })),
  });

  await role.populate("permissions.permission");

  await recordActivity({
    organization: orgId,
    performedBy,
    module: "roles",
    action: "created",
    entityId: role._id,
    entityType: "Role",
    summary: `Created role "${role.name}" with ${body.permissions.length} permission(s)`,
    newData: { name: role.name, permissionCount: body.permissions.length },
  });

  return role;
}

export async function updateRole(orgId: string, performedBy: string, id: string, body: z.infer<typeof updateRoleSchema>) {
  const role = await Role.findOne({ _id: id, organization: orgId });
  if (!role) {
    throw new ApiError(404, "Role not found");
  }
  if (role.isSystem) {
    throw new ApiError(403, "System roles cannot be modified");
  }

  const before = { name: role.name, isActive: role.isActive };

  if (body.name && body.name !== role.name) {
    const slug = slugify(body.name);
    const existing = await Role.findOne({ organization: orgId, slug, _id: { $ne: role._id } });
    if (existing) {
      throw new ApiError(409, "A role with this name already exists");
    }
    role.name = body.name;
    role.slug = slug;
  }

  if (body.description !== undefined) role.description = body.description;
  if (body.isActive !== undefined) role.isActive = body.isActive;

  await role.save();
  await role.populate("permissions.permission");

  if (before.name !== role.name || before.isActive !== role.isActive) {
    await recordActivity({
      organization: orgId,
      performedBy,
      module: "roles",
      action: "updated",
      entityId: role._id,
      entityType: "Role",
      summary: `Updated role "${role.name}"`,
      oldData: before,
      newData: { name: role.name, isActive: role.isActive },
    });
  }

  return role;
}

export async function updateRolePermissions(
  orgId: string,
  performedBy: string,
  id: string,
  body: z.infer<typeof updateRolePermissionsSchema>
) {
  const role = await Role.findOne({ _id: id, organization: orgId });
  if (!role) {
    throw new ApiError(404, "Role not found");
  }
  if (role.isSystem) {
    throw new ApiError(403, "System role permissions cannot be modified");
  }

  await assertPermissionsExist(body.permissions);
  const previousCount = role.permissions.length;

  const updated = await Role.findByIdAndUpdate(
    role._id,
    { $set: { permissions: body.permissions.map((p) => ({ permission: p.permission, conditions: p.conditions ?? null })) } },
    { new: true }
  ).populate("permissions.permission");

  await invalidateRolePermissions(role._id.toString());

  await recordActivity({
    organization: orgId,
    performedBy,
    module: "roles",
    action: "permissions_changed",
    entityId: role._id,
    entityType: "Role",
    summary: `Changed permissions on "${role.name}" (${previousCount} -> ${body.permissions.length})`,
    oldData: { permissionCount: previousCount },
    newData: { permissionCount: body.permissions.length },
  });

  return updated;
}

export async function deleteRole(orgId: string, performedBy: string, id: string) {
  const role = await Role.findOne({ _id: id, organization: orgId });
  if (!role) {
    throw new ApiError(404, "Role not found");
  }
  if (role.isSystem) {
    throw new ApiError(403, "System roles cannot be deleted");
  }

  const assignedCount = await User.countDocuments({ role: role._id });
  if (assignedCount > 0) {
    throw new ApiError(409, `Cannot delete: ${assignedCount} user(s) still have this role`);
  }

  const roleName = role.name;
  await role.deleteOne();
  await invalidateRolePermissions(role._id.toString());

  await recordActivity({
    organization: orgId,
    performedBy,
    module: "roles",
    action: "deleted",
    entityId: role._id,
    entityType: "Role",
    summary: `Deleted role "${roleName}"`,
  });
}
