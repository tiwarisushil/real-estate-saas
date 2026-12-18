import bcrypt from "bcryptjs";
import { z } from "zod";
import { Types } from "mongoose";
import { Lead } from "../../models/Lead";
import { Organization, effectiveAccess, type OrgAccess } from "../../models/Organization";
import { Project } from "../../models/Project";
import { Role } from "../../models/Role";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import { slugify } from "../../utils/slugify";
import { ensureLeadStatuses } from "../leadStatus/leadStatus.defaults";
import { ensureVocabulary } from "../vocabulary/vocabulary.defaults";
import { invalidateOrgAccess } from "../../middleware/orgAccess";
import {
  createOrganizationSchema,
  listOrganizationsQuerySchema,
  updateAccessSchema,
  updateOrganizationSchema,
} from "./organization.validation";

async function generateUniqueSlug(name: string): Promise<string> {
  const base = slugify(name) || "org";
  let slug = base;
  let suffix = 2;
  while (await Organization.exists({ slug })) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  return slug;
}

export async function listOrganizations(query: z.infer<typeof listOrganizationsQuerySchema>) {
  const filter: Record<string, unknown> = {};
  if (query.subscriptionPlan) filter.subscriptionPlan = query.subscriptionPlan;
  if (query.isActive) filter.isActive = query.isActive === "true";
  if (query.access) filter.access = query.access;
  if (query.search) {
    filter.$or = [
      { name: { $regex: query.search, $options: "i" } },
      { email: { $regex: query.search, $options: "i" } },
      { city: { $regex: query.search, $options: "i" } },
    ];
  }

  const organizations = await Organization.find(filter).sort({ createdAt: -1 }).lean();
  const ids = organizations.map((o) => o._id);

  const [userCounts, projectCounts, leadCounts] = await Promise.all([
    User.aggregate([{ $match: { organization: { $in: ids } } }, { $group: { _id: "$organization", count: { $sum: 1 } } }]),
    Project.aggregate([{ $match: { organization: { $in: ids } } }, { $group: { _id: "$organization", count: { $sum: 1 } } }]),
    Lead.aggregate([{ $match: { organization: { $in: ids } } }, { $group: { _id: "$organization", count: { $sum: 1 } } }]),
  ]);

  const toMap = (rows: Array<{ _id: Types.ObjectId; count: number }>) =>
    new Map(rows.map((r) => [r._id.toString(), r.count]));
  const users = toMap(userCounts);
  const projects = toMap(projectCounts);
  const leads = toMap(leadCounts);

  return organizations.map((org) => ({
    ...org,
    userCount: users.get(org._id.toString()) ?? 0,
    projectCount: projects.get(org._id.toString()) ?? 0,
    leadCount: leads.get(org._id.toString()) ?? 0,
  }));
}

export async function getOrganizationById(id: string) {
  const organization = await Organization.findById(id).lean();
  if (!organization) {
    throw new ApiError(404, "Organization not found");
  }

  const [userCount, projectCount, leadCount] = await Promise.all([
    User.countDocuments({ organization: id }),
    Project.countDocuments({ organization: id }),
    Lead.countDocuments({ organization: id }),
  ]);

  return { ...organization, userCount, projectCount, leadCount };
}

export async function createOrganization(body: z.infer<typeof createOrganizationSchema>) {
  const { admin, ...orgFields } = body;

  if (admin && (await User.findOne({ email: admin.email.toLowerCase() }))) {
    throw new ApiError(409, "An account with the admin email already exists");
  }

  const organization = await Organization.create({
    ...orgFields,
    slug: await generateUniqueSlug(body.name),
  });

  // Every tenant starts with the default pipeline and pick-lists, which it then renames
  // and extends to match how it actually works.
  await ensureLeadStatuses(organization._id.toString());
  await ensureVocabulary(organization._id.toString());

  if (admin) {
    const orgAdminRole = await Role.findOne({ organization: null, slug: "org_admin" });
    if (!orgAdminRole) {
      throw new ApiError(500, "org_admin system role is not seeded");
    }
    await User.create({
      organization: organization._id,
      email: admin.email.toLowerCase(),
      passwordHash: await bcrypt.hash(admin.password, 10),
      firstName: admin.firstName,
      lastName: admin.lastName,
      role: orgAdminRole._id,
      status: "active",
    });
  }

  return organization;
}

export async function updateOrganization(id: string, body: z.infer<typeof updateOrganizationSchema>) {
  const organization = await Organization.findById(id);
  if (!organization) {
    throw new ApiError(404, "Organization not found");
  }

  if (body.name && body.name !== organization.name) {
    organization.slug = await generateUniqueSlug(body.name);
  }

  Object.assign(organization, body);
  await organization.save();
  return organization;
}

/**
 * Moves an organization between active, suspended and blocked.
 *
 * `isActive` is written alongside as the mirror the platform list and stats query — this is
 * the one place it is allowed to change, so the two can never disagree about whether a
 * tenant is switched off.
 */
export async function updateAccess(
  id: string,
  changedBy: string,
  body: z.infer<typeof updateAccessSchema>
) {
  const organization = await Organization.findById(id);
  if (!organization) {
    throw new ApiError(404, "Organization not found");
  }

  organization.access = body.access as OrgAccess;
  organization.accessReason = body.access === "active" ? undefined : body.reason;
  organization.accessChangedAt = new Date();
  organization.accessChangedBy = new Types.ObjectId(changedBy);
  organization.isActive = body.access !== "blocked";
  if (body.subscriptionStatus) organization.subscriptionStatus = body.subscriptionStatus;

  await organization.save();
  // The guard caches access for a few seconds; drop it so a block bites immediately.
  await invalidateOrgAccess(id);

  return organization;
}

/** Blocks rather than dropping tenant data. Kept for the DELETE route's old meaning. */
export async function deactivateOrganization(id: string, changedBy: string) {
  return updateAccess(id, changedBy, {
    access: "blocked",
    reason: "Account closed by the platform administrator.",
    subscriptionStatus: "inactive",
  });
}

/** Platform-wide totals for the super admin dashboard. */
export async function getPlatformStats() {
  const [totalOrgs, activeOrgs, totalUsers, totalProjects, totalLeads, planBreakdown] = await Promise.all([
    Organization.countDocuments(),
    Organization.countDocuments({ isActive: true }),
    User.countDocuments({ organization: { $ne: null } }),
    Project.countDocuments(),
    Lead.countDocuments(),
    Organization.aggregate([{ $group: { _id: "$subscriptionPlan", count: { $sum: 1 } } }]),
  ]);

  return {
    totalOrgs,
    activeOrgs,
    inactiveOrgs: totalOrgs - activeOrgs,
    totalUsers,
    totalProjects,
    totalLeads,
    planBreakdown: planBreakdown.map((row) => ({ plan: row._id ?? "free", count: row.count })),
  };
}
