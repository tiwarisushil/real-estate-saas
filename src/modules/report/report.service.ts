import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { listStatuses } from "../leadStatus/leadStatus.service";
import { listVocabulary } from "../vocabulary/vocabulary.service";
import { fillMonths, monthWindowStart } from "./monthly";
import { leadReportQuerySchema } from "./report.validation";

type Id = Types.ObjectId;

export interface Slice {
  key: string;
  label: string;
  color?: string;
  count: number;
  /** Only on slices where it means something — a source, an owner, a project. */
  won?: number;
  lost?: number;
  open?: number;
  conversion?: number;
}

export interface LeadReport {
  window: { from: string | null; to: string | null };
  totals: {
    total: number;
    won: number;
    lost: number;
    open: number;
    /** Won as a share of *decided* leads. Leads still in play are not failures yet. */
    conversion: number;
    /** Won as a share of everything, which is what a monthly review usually asks for. */
    winRateAll: number;
  };
  byStage: Slice[];
  bySource: Slice[];
  byOwner: Slice[];
  byProject: Slice[];
  lostReasons: Slice[];
  /**
   * The comparison strip: the last N months, zero-filled, and deliberately *not* narrowed by
   * the report window — see `monthly.ts`. Ignores every filter but the row-level scope, so a
   * quarter looked at closely still has the year behind it.
   */
  monthly: Array<{ month: string; total: number; won: number; lost: number }>;
  /** How long a decided lead took, in days. */
  cycle: { wonDays: number | null; lostDays: number | null };
}

/**
 * The report window filters on when the lead was *created*, not when it closed.
 *
 * That is the honest reading for a source report — "the leads that came in from 99acres in
 * March converted at 8%" — and it is what a marketing spend comparison needs, since the
 * spend is booked when the leads arrive.
 */
function baseMatch(orgId: string, query: z.infer<typeof leadReportQuerySchema>, scope: Record<string, unknown>) {
  const match: Record<string, unknown> = { organization: new Types.ObjectId(orgId) };

  if (query.from || query.to) {
    const createdAt: Record<string, Date> = {};
    if (query.from) createdAt.$gte = query.from;
    if (query.to) createdAt.$lte = query.to;
    match.createdAt = createdAt;
  }
  if (query.project) match.project = new Types.ObjectId(query.project);
  if (query.source) match.source = query.source;
  if (query.assignedTo) match.assignedTo = new Types.ObjectId(query.assignedTo);

  // Row-level scoping travels here like everywhere else: a sales exec's report is their
  // own leads, not the org's.
  for (const [field, value] of Object.entries(scope)) match[field] = value;

  return match;
}

/** Groups a set of leads by one field, counting won/lost/open within each group. */
async function groupBy(
  match: Record<string, unknown>,
  field: string,
  stageOf: Map<string, string>
): Promise<Map<string, { count: number; won: number; lost: number; open: number }>> {
  const rows = await Lead.aggregate<{ _id: unknown; status: string; n: number }>([
    { $match: match },
    { $group: { _id: { group: `$${field}`, status: "$status" }, n: { $sum: 1 } } },
    { $project: { _id: "$_id.group", status: "$_id.status", n: 1 } },
  ]);

  const out = new Map<string, { count: number; won: number; lost: number; open: number }>();
  for (const row of rows) {
    const key = row._id == null ? "" : String(row._id);
    const bucket = out.get(key) ?? { count: 0, won: 0, lost: 0, open: 0 };
    bucket.count += row.n;
    const stage = stageOf.get(row.status) ?? "open";
    if (stage === "won") bucket.won += row.n;
    else if (stage === "lost") bucket.lost += row.n;
    else bucket.open += row.n;
    out.set(key, bucket);
  }
  return out;
}

function withConversion(bucket: { count: number; won: number; lost: number; open: number }) {
  const decided = bucket.won + bucket.lost;
  return {
    ...bucket,
    // Undecided leads are excluded: a source whose leads are all still in play has no
    // conversion rate yet, and showing 0% would read as failure.
    conversion: decided > 0 ? Math.round((bucket.won / decided) * 1000) / 10 : 0,
  };
}

/** Average days from created to the move that decided the lead. */
async function decisionCycle(
  match: Record<string, unknown>,
  keys: string[]
): Promise<number | null> {
  if (keys.length === 0) return null;

  const leads = await Lead.find({ ...match, status: { $in: keys } })
    .select("_id createdAt")
    .lean<Array<{ _id: Id; createdAt: Date }>>();
  if (leads.length === 0) return null;

  // The deciding move is the last status_change into one of those stages.
  const decisions = await LeadActivity.aggregate<{ _id: Id; at: Date }>([
    {
      $match: {
        lead: { $in: leads.map((l) => l._id) },
        type: "status_change",
        "metadata.newStatus": { $in: keys },
      },
    },
    { $group: { _id: "$lead", at: { $max: "$createdAt" } } },
  ]);

  const decidedAt = new Map(decisions.map((d) => [String(d._id), d.at]));
  const spans = leads
    .map((lead) => {
      const at = decidedAt.get(String(lead._id));
      if (!at) return null;
      return (new Date(at).getTime() - new Date(lead.createdAt).getTime()) / 86_400_000;
    })
    .filter((days): days is number => days !== null && days >= 0);

  if (spans.length === 0) return null;
  return Math.round((spans.reduce((sum, d) => sum + d, 0) / spans.length) * 10) / 10;
}

export async function leadReport(
  orgId: string,
  query: z.infer<typeof leadReportQuerySchema>,
  scope: Record<string, unknown> = {}
): Promise<LeadReport> {
  const match = baseMatch(orgId, query, scope);

  /*
   * The strip's own match: the same org, project, source and owner filters, minus the date
   * window it is supposed to span. Row-level scope stays — a sales exec's history is still
   * their own leads.
   */
  const monthMatch = { ...match };
  delete monthMatch.createdAt;

  const [statuses, sources, lostReasonEntries] = await Promise.all([
    listStatuses(orgId),
    listVocabulary(orgId, "lead_source"),
    listVocabulary(orgId, "lead_lost_reason"),
  ]);

  // Stage is the semantic bucket; a renamed "Booking" must still count as won.
  const stageOf = new Map(statuses.map((s) => [s.key, s.stage]));
  const wonKeys = statuses.filter((s) => s.stage === "won").map((s) => s.key);
  const lostKeys = statuses.filter((s) => s.stage === "lost").map((s) => s.key);

  const [byStatus, bySourceRaw, byOwnerRaw, byProjectRaw, lostRaw, trendRaw, wonDays, lostDays] =
    await Promise.all([
      groupBy(match, "status", stageOf),
      groupBy(match, "source", stageOf),
      groupBy(match, "assignedTo", stageOf),
      groupBy(match, "project", stageOf),
      Lead.aggregate<{ _id: string | null; n: number }>([
        { $match: { ...match, status: { $in: lostKeys } } },
        { $group: { _id: "$lostReasonKey", n: { $sum: 1 } } },
      ]),
      Lead.aggregate<{ _id: string; total: number; won: number; lost: number }>([
        // `monthMatch`, not `match`: the strip carries its own window.
        { $match: { ...monthMatch, createdAt: { $gte: monthWindowStart(query.months) } } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
            total: { $sum: 1 },
            won: { $sum: { $cond: [{ $in: ["$status", wonKeys] }, 1, 0] } },
            lost: { $sum: { $cond: [{ $in: ["$status", lostKeys] }, 1, 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      decisionCycle(match, wonKeys),
      decisionCycle(match, lostKeys),
    ]);

  let total = 0;
  let won = 0;
  let lost = 0;
  for (const bucket of byStatus.values()) {
    total += bucket.count;
    won += bucket.won;
    lost += bucket.lost;
  }
  const open = total - won - lost;
  const decided = won + lost;

  const byStage: Slice[] = statuses
    .map((status) => {
      const bucket = byStatus.get(status.key);
      return {
        key: status.key,
        label: status.label,
        color: status.color,
        count: bucket?.count ?? 0,
      };
    })
    .filter((slice) => slice.count > 0);

  const bySource: Slice[] = sources
    .map((entry) => {
      const bucket = bySourceRaw.get(entry.key) ?? { count: 0, won: 0, lost: 0, open: 0 };
      return { key: entry.key, label: entry.label, color: entry.color, ...withConversion(bucket) };
    })
    .filter((slice) => slice.count > 0)
    .sort((a, b) => b.count - a.count);

  // Owners and projects are resolved by lookup rather than a vocabulary list.
  const ownerIds = [...byOwnerRaw.keys()].filter(Boolean);
  const projectIds = [...byProjectRaw.keys()].filter(Boolean);
  const [owners, projects] = await Promise.all([
    ownerIds.length
      ? Lead.db
          .collection("users")
          .find({ _id: { $in: ownerIds.map((id) => new Types.ObjectId(id)) } })
          .project({ firstName: 1, lastName: 1 })
          .toArray()
      : [],
    projectIds.length
      ? Lead.db
          .collection("projects")
          .find({ _id: { $in: projectIds.map((id) => new Types.ObjectId(id)) } })
          .project({ name: 1 })
          .toArray()
      : [],
  ]);
  const ownerName = new Map(
    owners.map((u) => [String(u._id), `${u.firstName} ${u.lastName ?? ""}`.trim()])
  );
  const projectName = new Map(projects.map((p) => [String(p._id), String(p.name)]));

  const byOwner: Slice[] = [...byOwnerRaw.entries()]
    .map(([key, bucket]) => ({
      key: key || "unassigned",
      label: key ? (ownerName.get(key) ?? "Unknown") : "Unassigned",
      ...withConversion(bucket),
    }))
    .sort((a, b) => b.count - a.count);

  const byProject: Slice[] = [...byProjectRaw.entries()]
    .map(([key, bucket]) => ({
      key: key || "none",
      label: key ? (projectName.get(key) ?? "Unknown") : "No project",
      ...withConversion(bucket),
    }))
    .sort((a, b) => b.count - a.count);

  const reasonLabel = new Map(lostReasonEntries.map((e) => [e.key, e]));
  const lostReasons: Slice[] = lostRaw
    .map((row) => {
      const entry = row._id ? reasonLabel.get(row._id) : undefined;
      return {
        // Leads lost before reasons existed carry no key; they are shown honestly rather
        // than folded into "Other", which would invent data.
        key: row._id ?? "unrecorded",
        label: entry?.label ?? (row._id ? row._id : "Not recorded"),
        color: entry?.color,
        count: row.n,
      };
    })
    .sort((a, b) => b.count - a.count);

  return {
    window: {
      from: query.from ? query.from.toISOString() : null,
      to: query.to ? query.to.toISOString() : null,
    },
    totals: {
      total,
      won,
      lost,
      open,
      conversion: decided > 0 ? Math.round((won / decided) * 1000) / 10 : 0,
      winRateAll: total > 0 ? Math.round((won / total) * 1000) / 10 : 0,
    },
    byStage,
    bySource,
    byOwner,
    byProject,
    lostReasons,
    monthly: fillMonths(
      query.months,
      trendRaw.map((row) => ({ month: row._id, total: row.total, won: row.won, lost: row.lost })),
      { total: 0, won: 0, lost: 0 }
    ),
    cycle: { wonDays, lostDays },
  };
}
