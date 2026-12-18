import { z } from "zod";
import { Types } from "mongoose";
import { Lead } from "../../models/Lead";
import { LeadStatus, type LeadStatusDocument } from "../../models/LeadStatus";
import { ApiError } from "../../utils/ApiError";
import { slugify } from "../../utils/slugify";
import { ensureLeadStatuses } from "./leadStatus.defaults";
import {
  createLeadStatusSchema,
  deleteLeadStatusSchema,
  reorderLeadStatusesSchema,
  updateLeadStatusSchema,
} from "./leadStatus.validation";

export { ensureLeadStatuses };

/**
 * Every status an org has, in board order. Provisions the defaults on first call so orgs
 * that predate custom pipelines behave exactly like new ones.
 */
export async function listStatuses(orgId: string, opts: { activeOnly?: boolean } = {}) {
  await ensureLeadStatuses(orgId);
  const filter: Record<string, unknown> = { organization: new Types.ObjectId(orgId) };
  if (opts.activeOnly) filter.isActive = true;
  return LeadStatus.find(filter).sort({ order: 1, createdAt: 1 }).lean();
}

/** Status keys an org accepts on a lead right now — the whitelist for writes. */
export async function activeStatusKeys(orgId: string): Promise<string[]> {
  const statuses = await listStatuses(orgId, { activeOnly: true });
  return statuses.map((s) => s.key);
}

/** The status a new lead lands on: the org's flagged default, else the first in board order. */
export async function defaultStatusKey(orgId: string): Promise<string> {
  const statuses = await listStatuses(orgId, { activeOnly: true });
  const fallback = statuses.find((s) => s.isDefault) ?? statuses[0];
  if (!fallback) throw new ApiError(500, "Organization has no lead statuses configured");
  return fallback.key;
}

/** Throws unless `key` is a status this org can currently move a lead to. */
export async function assertStatusAllowed(orgId: string, key: string): Promise<LeadStatusDocument> {
  await ensureLeadStatuses(orgId);
  const status = await LeadStatus.findOne({ organization: orgId, key });
  if (!status) {
    throw new ApiError(400, `"${key}" is not a status in this organization's pipeline`);
  }
  if (!status.isActive) {
    throw new ApiError(400, `"${status.label}" has been retired and can no longer be set`);
  }
  return status;
}

/** Board columns: open stages only, so won/lost leads don't clutter the kanban. */
export async function pipelineStatusKeys(orgId: string): Promise<string[]> {
  const statuses = await listStatuses(orgId, { activeOnly: true });
  return statuses.filter((s) => s.stage === "open").map((s) => s.key);
}

/**
 * Status keys bucketed by semantic stage. Every aggregation that used to hardcode
 * "booking" or ["lost","junk"] resolves through here instead, so an org renaming or adding
 * stages keeps correct conversion and pipeline maths.
 *
 * Retired statuses are included: leads parked on them still count towards won/lost totals.
 */
export async function stageKeys(orgId: string): Promise<{ open: string[]; won: string[]; lost: string[] }> {
  const statuses = await listStatuses(orgId);
  return {
    open: statuses.filter((s) => s.stage === "open").map((s) => s.key),
    won: statuses.filter((s) => s.stage === "won").map((s) => s.key),
    lost: statuses.filter((s) => s.stage === "lost").map((s) => s.key),
  };
}

async function uniqueKeyFor(orgId: string, label: string): Promise<string> {
  const base = slugify(label) || "status";
  let key = base;
  let suffix = 2;
  while (await LeadStatus.exists({ organization: orgId, key })) {
    key = `${base}-${suffix}`;
    suffix += 1;
  }
  return key;
}

export async function createStatus(orgId: string, body: z.infer<typeof createLeadStatusSchema>) {
  await ensureLeadStatuses(orgId);

  const last = await LeadStatus.findOne({ organization: orgId }).sort({ order: -1 }).lean();

  return LeadStatus.create({
    organization: orgId,
    key: await uniqueKeyFor(orgId, body.label),
    label: body.label,
    color: body.color ?? "#2563eb",
    stage: body.stage ?? "open",
    requiresRemark: body.requiresRemark ?? false,
    schedulesVisit: body.schedulesVisit ?? false,
    completesVisit: body.completesVisit ?? false,
    order: body.order ?? (last ? last.order + 1 : 0),
    isSystem: false,
    isActive: true,
  });
}

export async function updateStatus(orgId: string, id: string, body: z.infer<typeof updateLeadStatusSchema>) {
  const status = await LeadStatus.findOne({ _id: id, organization: orgId });
  if (!status) {
    throw new ApiError(404, "Status not found");
  }

  // A retired status can't also be the landing spot for new leads.
  if (body.isActive === false && status.isDefault) {
    throw new ApiError(400, "Set another status as the default before retiring this one");
  }

  if (body.isDefault) {
    await LeadStatus.updateMany({ organization: orgId, _id: { $ne: status._id } }, { $set: { isDefault: false } });
    status.isActive = true;
  }

  // `key` is deliberately never reassigned — leads reference it, and a rename is a label change.
  Object.assign(status, body);
  await status.save();
  return status;
}

export async function reorderStatuses(orgId: string, body: z.infer<typeof reorderLeadStatusesSchema>) {
  const owned = await LeadStatus.find({ organization: orgId, _id: { $in: body.ids } })
    .select("_id")
    .lean();
  if (owned.length !== body.ids.length) {
    throw new ApiError(400, "Reorder list contains a status from another organization");
  }

  await LeadStatus.bulkWrite(
    body.ids.map((id, index) => ({
      updateOne: { filter: { _id: id, organization: orgId }, update: { $set: { order: index } } },
    }))
  );

  return listStatuses(orgId);
}

/**
 * Deletes a custom status, moving its leads onto `reassignTo` first so nothing is left
 * pointing at a key that no longer resolves. System statuses are retired, never deleted.
 */
export async function deleteStatus(orgId: string, id: string, body: z.infer<typeof deleteLeadStatusSchema>) {
  const status = await LeadStatus.findOne({ _id: id, organization: orgId });
  if (!status) {
    throw new ApiError(404, "Status not found");
  }
  if (status.isSystem) {
    throw new ApiError(400, "Built-in statuses can be renamed or retired, but not deleted");
  }
  if (status.isDefault) {
    throw new ApiError(400, "Set another status as the default before deleting this one");
  }

  const target = await LeadStatus.findOne({ _id: body.reassignTo, organization: orgId });
  if (!target) {
    throw new ApiError(400, "Reassignment target is not a status in this organization");
  }
  if (target._id.equals(status._id)) {
    throw new ApiError(400, "Cannot reassign leads to the status being deleted");
  }

  const moved = await Lead.updateMany(
    { organization: orgId, status: status.key },
    { $set: { status: target.key } }
  );
  await status.deleteOne();

  return { deleted: status.key, reassignedTo: target.key, leadsMoved: moved.modifiedCount };
}

/** How many leads sit on each status — drives the counts beside the settings list. */
export async function statusUsage(orgId: string) {
  const rows = await Lead.aggregate<{ _id: string; count: number }>([
    { $match: { organization: new Types.ObjectId(orgId) } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((r) => [r._id, r.count]));
}
