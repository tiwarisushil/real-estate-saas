import { Types } from "mongoose";
import { z } from "zod";
import { DashboardLayout, WIDGET_SIZES } from "../../models/DashboardLayout";
import { Role } from "../../models/Role";
import { ApiError } from "../../utils/ApiError";

export const saveLayoutSchema = z.object({
  /** Omit (or null) to edit the organization-wide default. */
  role: z.string().nullable().optional(),
  widgets: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(60),
        size: z.enum(WIDGET_SIZES).default("md"),
      })
    )
    .max(40),
});

export const layoutQuerySchema = z.object({
  role: z.string().optional(),
});

async function assertRoleInOrg(orgId: string, roleId?: string | null) {
  if (!roleId) return;
  // System roles are shared across tenants (organization: null) and are valid targets too.
  const ok = await Role.exists({ _id: roleId, $or: [{ organization: orgId }, { organization: null }] });
  if (!ok) throw new ApiError(400, "Role does not exist in this organization");
}

/**
 * The layout that applies to a given role: its own if one is saved, otherwise the
 * organization default. Returns null when neither exists, letting the client fall back to
 * the built-in layout for that role — a fresh org gets a sensible home with no setup.
 */
export async function resolveLayout(orgId: string, roleId?: string | null) {
  if (roleId) {
    const forRole = await DashboardLayout.findOne({ organization: orgId, role: roleId }).lean();
    if (forRole) return { ...forRole, source: "role" as const };
  }

  const orgDefault = await DashboardLayout.findOne({ organization: orgId, role: null }).lean();
  return orgDefault ? { ...orgDefault, source: "organization" as const } : null;
}

/** Every saved layout for the org — what the customiser lists so an admin can see overrides. */
export async function listLayouts(orgId: string) {
  return DashboardLayout.find({ organization: new Types.ObjectId(orgId) })
    .populate("role", "name slug")
    .sort({ role: 1 })
    .lean();
}

export async function saveLayout(orgId: string, updatedBy: string, body: z.infer<typeof saveLayoutSchema>) {
  const role = body.role || null;
  await assertRoleInOrg(orgId, role);

  return DashboardLayout.findOneAndUpdate(
    { organization: orgId, role },
    { $set: { widgets: body.widgets, updatedBy } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

/** Drops a saved layout so the org default (or the built-in) takes over again. */
export async function resetLayout(orgId: string, roleId?: string | null) {
  const role = roleId || null;
  const deleted = await DashboardLayout.findOneAndDelete({ organization: orgId, role });
  if (!deleted) {
    throw new ApiError(404, "No saved layout to reset");
  }
}
