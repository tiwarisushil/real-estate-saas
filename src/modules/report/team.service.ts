import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { LeadAssignment } from "../../models/LeadAssignment";
import { SiteVisit, OPEN_VISIT_STATUSES } from "../../models/SiteVisit";
import { User } from "../../models/User";
import { listStatuses } from "../leadStatus/leadStatus.service";
import { fillMonths, monthWindowStart } from "./monthly";
import { teamReportQuerySchema } from "./report.validation";

type Id = Types.ObjectId;

export interface StatusHolding {
  key: string;
  label: string;
  color?: string;
  count: number;
}

export interface PersonRow {
  userId: string;
  name: string;
  role: string | null;
  status: string;

  /** What they are carrying right now, regardless of the window. */
  holding: { total: number; open: number; won: number; lost: number };
  byStatus: StatusHolding[];

  /** What they closed inside the window. */
  closedWon: number;
  closedLost: number;
  conversion: number;
  avgDaysToWin: number | null;

  visitsBooked: number;
  visitsCompleted: number;
  visitsNoShow: number;
  callsLogged: number;

  /** Leads that moved onto and off them inside the window. */
  received: number;
  givenAway: number;
}

export interface Flow {
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  count: number;
  /** The actual words people gave. Free text, so it is shown, not counted. */
  reasons: string[];
}

export interface TeamReport {
  window: { from: string | null; to: string | null };
  people: PersonRow[];
  flows: Flow[];
  /** The structured half of "why" — how the move was made, which does aggregate. */
  moveTypes: Array<{ key: string; label: string; count: number }>;
  totals: { reassignments: number; peopleInvolved: number };
  /**
   * The comparison strip: deals decided per month across the whole team, zero-filled and
   * outside the report window — see `monthly.ts`. Counted on the date of the deciding move,
   * matching how "closed" is counted everywhere else on this report.
   */
  monthly: Array<{ month: string; won: number; lost: number }>;
}

const TYPE_LABELS: Record<string, string> = {
  initial: "First owner",
  manual: "Moved one at a time",
  bulk: "Moved in bulk",
  exit_transfer: "Handover when someone left",
  undo: "Put back",
};

function windowMatch(query: z.infer<typeof teamReportQuerySchema>): Record<string, unknown> {
  if (!query.from && !query.to) return {};
  const range: Record<string, Date> = {};
  if (query.from) range.$gte = query.from;
  if (query.to) range.$lte = query.to;
  return { createdAt: range };
}

/**
 * How each person is doing, and how work moves between them.
 *
 * Two different clocks are deliberately in play. "Holding" is *now* — what is on somebody's
 * desk this morning, which is the workload question and has no window. "Closed" is inside
 * the window, because a month's performance means the deals decided that month, not the
 * leads that happened to arrive in it.
 */
export async function teamReport(
  orgId: string,
  query: z.infer<typeof teamReportQuerySchema>
): Promise<TeamReport> {
  const org = new Types.ObjectId(orgId);
  const range = windowMatch(query);
  const statuses = await listStatuses(orgId);
  const stageOf = new Map(statuses.map((s) => [s.key, s.stage]));
  const labelOf = new Map(statuses.map((s) => [s.key, s]));
  const wonKeys = statuses.filter((s) => s.stage === "won").map((s) => s.key);
  const lostKeys = statuses.filter((s) => s.stage === "lost").map((s) => s.key);

  const staff = await User.find({ organization: org })
    .select("firstName lastName status role")
    .populate<{ role: { name: string } | null }>("role", "name")
    .lean();

  const nameOf = new Map<string, string>(
    staff.map((u) => [String(u._id), `${u.firstName} ${u.lastName ?? ""}`.trim()])
  );

  /* ------------------------------------------------------ what they hold now */
  const holdings = await Lead.aggregate<{ _id: { user: Id | null; status: string }; n: number }>([
    { $match: { organization: org, assignedTo: { $ne: null } } },
    { $group: { _id: { user: "$assignedTo", status: "$status" }, n: { $sum: 1 } } },
  ]);

  /* --------------------------------------------------- what they closed, when */
  /*
   * Credited to whoever holds the lead now rather than to whoever clicked the button. A
   * booking is the end of work somebody did across weeks; attributing it to the last person
   * to touch a dropdown would let a manager closing deals on the team's behalf take all of it.
   */
  const decisions = await LeadActivity.aggregate<{
    _id: Id;
    newStatus: string;
    at: Date;
  }>([
    {
      $match: {
        type: "status_change",
        "metadata.newStatus": { $in: [...wonKeys, ...lostKeys] },
        ...range,
      },
    },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: "$lead",
        newStatus: { $first: "$metadata.newStatus" },
        at: { $first: "$createdAt" },
      },
    },
  ]);

  const decidedLeads = await Lead.find({ organization: org, _id: { $in: decisions.map((d) => d._id) } })
    .select("_id assignedTo status createdAt")
    .lean<Array<{ _id: Id; assignedTo?: Id | null; status: string; createdAt: Date }>>();
  const leadById = new Map(decidedLeads.map((l) => [String(l._id), l]));

  const closed = new Map<string, { won: number; lost: number; winDays: number[] }>();
  for (const decision of decisions) {
    const lead = leadById.get(String(decision._id));
    if (!lead?.assignedTo) continue;
    // Only count it if the lead actually ended up there — a lead decided as won and later
    // reopened is not a win sitting on somebody's record.
    const stage = stageOf.get(lead.status);
    if (stage !== "won" && stage !== "lost") continue;

    const key = String(lead.assignedTo);
    const bucket = closed.get(key) ?? { won: 0, lost: 0, winDays: [] };
    if (stage === "won") {
      bucket.won += 1;
      const days = (new Date(decision.at).getTime() - new Date(lead.createdAt).getTime()) / 86_400_000;
      if (days >= 0) bucket.winDays.push(days);
    } else {
      bucket.lost += 1;
    }
    closed.set(key, bucket);
  }

  /* ----------------------------------------------------------- visits & calls */
  const [visits, calls] = await Promise.all([
    SiteVisit.aggregate<{ _id: { user: Id; status: string }; n: number }>([
      { $match: { organization: org, ...range } },
      { $group: { _id: { user: "$assignedTo", status: "$status" }, n: { $sum: 1 } } },
    ]),
    LeadActivity.aggregate<{ _id: Id; n: number }>([
      { $match: { type: "call", ...range } },
      { $group: { _id: "$performedBy", n: { $sum: 1 } } },
    ]),
  ]);

  const visitCounts = new Map<string, { booked: number; completed: number; noShow: number }>();
  for (const row of visits) {
    if (!row._id.user) continue;
    const key = String(row._id.user);
    const bucket = visitCounts.get(key) ?? { booked: 0, completed: 0, noShow: 0 };
    if (OPEN_VISIT_STATUSES.includes(row._id.status as (typeof OPEN_VISIT_STATUSES)[number])) {
      bucket.booked += row.n;
    }
    if (row._id.status === "completed") bucket.completed += row.n;
    if (row._id.status === "no_show") bucket.noShow += row.n;
    visitCounts.set(key, bucket);
  }
  const callCounts = new Map(calls.filter((c) => c._id).map((c) => [String(c._id), c.n]));

  /* ------------------------------------------------------------ how work moved */
  const moves = await LeadAssignment.find({
    organization: org,
    type: { $ne: "initial" },
    ...(range.createdAt ? { assignedAt: range.createdAt } : {}),
  })
    .select("fromUser toUser reason type")
    .lean<Array<{ fromUser?: Id | null; toUser?: Id | null; reason?: string; type: string }>>();

  const received = new Map<string, number>();
  const givenAway = new Map<string, number>();
  const flowMap = new Map<string, Flow>();
  const typeCounts = new Map<string, number>();

  for (const move of moves) {
    typeCounts.set(move.type, (typeCounts.get(move.type) ?? 0) + 1);

    const from = move.fromUser ? String(move.fromUser) : "";
    const to = move.toUser ? String(move.toUser) : "";
    if (to) received.set(to, (received.get(to) ?? 0) + 1);
    if (from) givenAway.set(from, (givenAway.get(from) ?? 0) + 1);

    // A lead arriving from nobody is an assignment, not a handover between two people.
    if (!from) continue;

    const flowKey = `${from}->${to}`;
    const flow = flowMap.get(flowKey) ?? {
      fromId: from,
      fromName: nameOf.get(from) ?? "Unknown",
      toId: to || "unassigned",
      toName: to ? (nameOf.get(to) ?? "Unknown") : "the unassigned pool",
      count: 0,
      reasons: [],
    };
    flow.count += 1;
    const reason = move.reason?.trim();
    // Kept as words rather than counted: the reason is free text, so a chart of it would be
    // a chart of typing habits. A handful of the actual sentences is what tells you why.
    if (reason && flow.reasons.length < 5 && !flow.reasons.includes(reason)) {
      flow.reasons.push(reason);
    }
    flowMap.set(flowKey, flow);
  }

  /* --------------------------------------------------------------- assemble */
  const holdingByUser = new Map<string, Map<string, number>>();
  for (const row of holdings) {
    if (!row._id.user) continue;
    const key = String(row._id.user);
    const byStatus = holdingByUser.get(key) ?? new Map<string, number>();
    byStatus.set(row._id.status, (byStatus.get(row._id.status) ?? 0) + row.n);
    holdingByUser.set(key, byStatus);
  }

  const people: PersonRow[] = staff.map((person) => {
    const key = String(person._id);
    const byStatusMap = holdingByUser.get(key) ?? new Map<string, number>();

    let open = 0;
    let won = 0;
    let lost = 0;
    const byStatus: StatusHolding[] = [];
    for (const [statusKey, count] of byStatusMap) {
      const stage = stageOf.get(statusKey) ?? "open";
      if (stage === "won") won += count;
      else if (stage === "lost") lost += count;
      else open += count;

      const meta = labelOf.get(statusKey);
      byStatus.push({
        key: statusKey,
        label: meta?.label ?? statusKey,
        color: meta?.color,
        count,
      });
    }
    // In pipeline order, so a row reads left to right like the board does.
    byStatus.sort(
      (a, b) =>
        (labelOf.get(a.key)?.order ?? 99) - (labelOf.get(b.key)?.order ?? 99)
    );

    const closedBucket = closed.get(key) ?? { won: 0, lost: 0, winDays: [] };
    const decided = closedBucket.won + closedBucket.lost;
    const visitBucket = visitCounts.get(key) ?? { booked: 0, completed: 0, noShow: 0 };

    return {
      userId: key,
      name: nameOf.get(key) ?? "Unknown",
      role: person.role?.name ?? null,
      status: person.status ?? "active",
      holding: { total: open + won + lost, open, won, lost },
      byStatus,
      closedWon: closedBucket.won,
      closedLost: closedBucket.lost,
      conversion: decided > 0 ? Math.round((closedBucket.won / decided) * 1000) / 10 : 0,
      avgDaysToWin:
        closedBucket.winDays.length > 0
          ? Math.round(
              (closedBucket.winDays.reduce((sum, d) => sum + d, 0) / closedBucket.winDays.length) * 10
            ) / 10
          : null,
      visitsBooked: visitBucket.booked,
      visitsCompleted: visitBucket.completed,
      visitsNoShow: visitBucket.noShow,
      callsLogged: callCounts.get(key) ?? 0,
      received: received.get(key) ?? 0,
      givenAway: givenAway.get(key) ?? 0,
    };
  });

  // People carrying nothing and doing nothing in the window are noise on a team screen.
  const active = people.filter(
    (p) =>
      p.holding.total > 0 ||
      p.closedWon > 0 ||
      p.closedLost > 0 ||
      p.callsLogged > 0 ||
      p.received > 0 ||
      p.givenAway > 0
  );

  const flows = [...flowMap.values()].sort((a, b) => b.count - a.count);

  /*
   * Deals decided per month, team-wide. Read off the activity timeline rather than the leads
   * themselves because a lead only carries the stage it is in now — a lead won in March and
   * later reopened would otherwise disappear from March.
   */
  const monthlyRaw = await LeadActivity.aggregate<{ _id: string; won: number; lost: number }>([
    {
      $match: {
        type: "status_change",
        createdAt: { $gte: monthWindowStart(query.months) },
        "metadata.newStatus": { $in: [...wonKeys, ...lostKeys] },
      },
    },
    // The timeline has no organization of its own; the lead it hangs off carries it.
    { $lookup: { from: "leads", localField: "lead", foreignField: "_id", as: "leadDoc" } },
    { $match: { "leadDoc.organization": org } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
        won: { $sum: { $cond: [{ $in: ["$metadata.newStatus", wonKeys] }, 1, 0] } },
        lost: { $sum: { $cond: [{ $in: ["$metadata.newStatus", lostKeys] }, 1, 0] } },
      },
    },
  ]);

  return {
    window: {
      from: query.from ? query.from.toISOString() : null,
      to: query.to ? query.to.toISOString() : null,
    },
    monthly: fillMonths(
      query.months,
      monthlyRaw.map((row) => ({ month: row._id, won: row.won, lost: row.lost })),
      { won: 0, lost: 0 }
    ),
    people: active.sort((a, b) => b.closedWon - a.closedWon || b.holding.open - a.holding.open),
    flows,
    moveTypes: [...typeCounts.entries()]
      .map(([key, count]) => ({ key, label: TYPE_LABELS[key] ?? key, count }))
      .sort((a, b) => b.count - a.count),
    totals: {
      reassignments: moves.length,
      peopleInvolved: new Set([...received.keys(), ...givenAway.keys()]).size,
    },
  };
}
