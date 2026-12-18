import { Types } from "mongoose";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { Project } from "../../models/Project";
import { Property } from "../../models/Property";
import { LIVE, unitValueExpr } from "../property/property.service";
import { SiteVisit } from "../../models/SiteVisit";
import { User } from "../../models/User";
import { defaultStatusKey, listStatuses, stageKeys } from "../leadStatus/leadStatus.service";

function scope(orgId: string, permissionFilter: Record<string, unknown> = {}) {
  return { organization: new Types.ObjectId(orgId), ...permissionFilter };
}

function startOfMonth(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function startOfToday(): Date {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export async function getStats(orgId: string, permissionFilter: Record<string, unknown> = {}) {
  const org = new Types.ObjectId(orgId);
  const leadFilter = scope(orgId, permissionFilter);
  // Won/lost are whatever this org calls them, not fixed status names.
  const [stages, statuses] = await Promise.all([stageKeys(orgId), listStatuses(orgId)]);
  const statusMeta = new Map(statuses.map((s) => [s.key, s]));

  const [
    totalLeads,
    newLeadsToday,
    leadsThisMonth,
    wonLeads,
    lostLeads,
    statusCounts,
    sourceCounts,
    totalProjects,
    activeProjects,
    totalUsers,
    scheduledVisits,
    inventory,
    pipelineValue,
  ] = await Promise.all([
    Lead.countDocuments(leadFilter),
    Lead.countDocuments({ ...leadFilter, createdAt: { $gte: startOfToday() } }),
    Lead.countDocuments({ ...leadFilter, createdAt: { $gte: startOfMonth() } }),
    Lead.countDocuments({ ...leadFilter, status: { $in: stages.won } }),
    Lead.countDocuments({ ...leadFilter, status: { $in: stages.lost } }),
    Lead.aggregate([{ $match: leadFilter }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Lead.aggregate([{ $match: leadFilter }, { $group: { _id: "$source", count: { $sum: 1 } } }]),
    Project.countDocuments({ organization: org, isActive: true }),
    Project.countDocuments({ organization: org, status: "under_construction" }),
    User.countDocuments({ organization: org, status: "active" }),
    SiteVisit.countDocuments({ organization: org, status: "scheduled" }),
    Property.aggregate([
      { $match: { organization: org, ...LIVE } },
      { $group: { _id: "$status", count: { $sum: 1 }, value: { $sum: unitValueExpr } } },
    ]),
    Lead.aggregate([
      { $match: { ...leadFilter, status: { $nin: stages.lost } } },
      { $group: { _id: null, total: { $sum: "$budget.max" } } },
    ]),
  ]);

  const soldValue = inventory
    .filter((row) => row._id === "sold" || row._id === "booked")
    .reduce((sum, row) => sum + (row.value ?? 0), 0);

  return {
    totalLeads,
    newLeadsToday,
    leadsThisMonth,
    wonLeads,
    lostLeads,
    conversionRate: totalLeads > 0 ? Number(((wonLeads / totalLeads) * 100).toFixed(1)) : 0,
    pipelineValue: pipelineValue[0]?.total ?? 0,
    revenue: soldValue,
    totalProjects,
    activeProjects,
    totalUsers,
    scheduledVisits,
    availableUnits: inventory.find((row) => row._id === "available")?.count ?? 0,
    totalUnits: inventory.reduce((sum, row) => sum + row.count, 0),
    // Carry the org's own label and colour so widgets never have to guess at a status key.
    leadsByStatus: statusCounts.map((row) => ({
      status: row._id,
      label: statusMeta.get(row._id)?.label ?? row._id,
      color: statusMeta.get(row._id)?.color ?? "#94a3b8",
      count: row.count,
    })),
    leadsBySource: sourceCounts.map((row) => ({ source: row._id, count: row.count })),
  };
}

/**
 * Funnel steps in the org's configured order: every open stage, then the won stages that
 * close it out. Lost stages are exits, not steps, so they stay off the funnel.
 */
export async function getLeadFunnel(orgId: string, permissionFilter: Record<string, unknown> = {}) {
  const [rows, statuses] = await Promise.all([
    Lead.aggregate([
      { $match: scope(orgId, permissionFilter) },
      { $group: { _id: "$status", count: { $sum: 1 }, value: { $sum: "$budget.max" } } },
    ]),
    listStatuses(orgId, { activeOnly: true }),
  ]);

  const byStatus = new Map(rows.map((r) => [r._id, r]));
  return statuses
    .filter((s) => s.stage === "open" || s.stage === "won")
    .map((s) => ({
      status: s.key,
      label: s.label,
      color: s.color,
      count: byStatus.get(s.key)?.count ?? 0,
      value: byStatus.get(s.key)?.value ?? 0,
    }));
}

export async function getInventoryOverview(orgId: string) {
  const rows = await Property.aggregate([
    { $match: { organization: new Types.ObjectId(orgId), ...LIVE } },
    { $group: { _id: "$status", count: { $sum: 1 }, value: { $sum: unitValueExpr } } },
    { $sort: { count: -1 } },
  ]);

  return rows.map((row) => ({ status: row._id, count: row.count, value: row.value ?? 0 }));
}

export async function getTeamPerformance(orgId: string) {
  const org = new Types.ObjectId(orgId);
  const stages = await stageKeys(orgId);

  const rows = await Lead.aggregate([
    { $match: { organization: org, assignedTo: { $ne: null } } },
    {
      $group: {
        _id: "$assignedTo",
        totalLeads: { $sum: 1 },
        won: { $sum: { $cond: [{ $in: ["$status", stages.won] }, 1, 0] } },
        lost: { $sum: { $cond: [{ $in: ["$status", stages.lost] }, 1, 0] } },
        pipelineValue: { $sum: "$budget.max" },
      },
    },
    { $sort: { totalLeads: -1 } },
    { $limit: 10 },
    {
      $lookup: {
        from: "users",
        localField: "_id",
        foreignField: "_id",
        as: "user",
        pipeline: [{ $project: { firstName: 1, lastName: 1, email: 1 } }],
      },
    },
    { $unwind: "$user" },
  ]);

  return rows.map((row) => ({
    userId: row._id,
    name: `${row.user.firstName} ${row.user.lastName ?? ""}`.trim(),
    email: row.user.email,
    totalLeads: row.totalLeads,
    won: row.won,
    lost: row.lost,
    pipelineValue: row.pipelineValue ?? 0,
    conversionRate: row.totalLeads > 0 ? Number(((row.won / row.totalLeads) * 100).toFixed(1)) : 0,
  }));
}

export async function getRecentActivities(orgId: string, limit = 10) {
  const leadIds = await Lead.find({ organization: new Types.ObjectId(orgId) }).select("_id").limit(500).lean();

  const activities = await LeadActivity.find({ lead: { $in: leadIds.map((l) => l._id) } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate("lead", "firstName lastName")
    .populate("performedBy", "firstName lastName")
    .lean();

  return activities.map((a) => ({
    id: a._id,
    type: a.type,
    title: a.title,
    description: a.description,
    createdAt: a.createdAt,
    lead: a.lead,
    performedBy: a.performedBy,
  }));
}

/** "My work" summary for sales executives and telecallers. */
export async function getMyWork(orgId: string, userId: string) {
  const filter = { organization: new Types.ObjectId(orgId), assignedTo: new Types.ObjectId(userId) };
  const now = new Date();
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
  // "Untouched" means still sitting on whatever the org uses as its landing stage.
  const landingStatus = await defaultStatusKey(orgId);

  const [assigned, dueToday, overdue, untouched, upcomingVisits] = await Promise.all([
    Lead.countDocuments(filter),
    Lead.countDocuments({ ...filter, nextFollowUp: { $gte: startOfToday(), $lte: endOfToday } }),
    Lead.countDocuments({ ...filter, nextFollowUp: { $lt: startOfToday() } }),
    Lead.countDocuments({ ...filter, status: landingStatus }),
    SiteVisit.countDocuments({
      organization: new Types.ObjectId(orgId),
      assignedTo: new Types.ObjectId(userId),
      status: "scheduled",
      scheduledDate: { $gte: now },
    }),
  ]);

  return { assigned, dueToday, overdue, untouched, upcomingVisits };
}
