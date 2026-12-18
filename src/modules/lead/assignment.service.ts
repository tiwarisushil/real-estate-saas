import { Types } from "mongoose";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { LeadAssignment, type AssignmentType } from "../../models/LeadAssignment";
import { SiteVisit, OPEN_VISIT_STATUSES } from "../../models/SiteVisit";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import { notify } from "../../utils/notify";

/**
 * How long a bulk reassign or an exit transfer stays reversible. Long enough that a
 * mistake noticed the following Monday can still be put back, short enough that reversing
 * an ancient batch can't quietly undo weeks of deliberate work on top of it.
 */
export const UNDO_WINDOW_DAYS = 7;

type Id = Types.ObjectId;

export interface PersonRef {
  _id: Id;
  firstName: string;
  lastName?: string | null;
  status?: string;
}

export function personName(user: Pick<PersonRef, "firstName" | "lastName"> | null | undefined): string {
  if (!user) return "nobody";
  return `${user.firstName} ${user.lastName ?? ""}`.trim();
}

/**
 * A lead may only be handed to someone who is in this organization and can still log in.
 * Assigning work to a disabled account is how a book of leads goes quietly invisible: the
 * owner never sees it, and every `ownOnly` role is filtered away from it.
 *
 * `currentAssignee` exempts the person already holding the lead, so editing an unrelated
 * field on a lead whose owner has since been disabled doesn't fail — that lead needs a
 * transfer, not a blocked save.
 */
export async function assertAssignable(
  orgId: string,
  userId?: string | null,
  currentAssignee?: Id | string | null
): Promise<PersonRef | null> {
  if (!userId) return null;

  const user = await User.findOne({ _id: userId, organization: orgId })
    .select("firstName lastName status")
    .lean<PersonRef>();
  if (!user) {
    throw new ApiError(400, "That person is not a user in this organization");
  }

  const unchanged = currentAssignee != null && String(currentAssignee) === String(userId);
  if (user.status === "disabled" && !unchanged) {
    throw new ApiError(
      400,
      `${personName(user)}'s account is disabled — pick someone who can still log in`
    );
  }
  return user;
}

interface ChangeTarget {
  _id: Id;
  assignedTo?: Id | null;
}

export interface OwnershipChangeInput {
  orgId: string;
  performedBy: string;
  /** Leads to move, each carrying the owner it has right now. */
  targets: ChangeTarget[];
  toUser: Id | null;
  toUserName: string;
  type: AssignmentType;
  reason?: string;
  note?: string;
  /** Supply one to group a multi-lead operation so it can be reversed as a unit. */
  batch?: Id | null;
}

export interface OwnershipChangeResult {
  moved: number;
  visitsMoved: number;
  batch: Id | null;
}

/**
 * The single place a lead's owner changes. Everything — the lead screen, bulk actions,
 * exit transfers, undo — comes through here, so the ledger, the timeline and the site-visit
 * cascade can never be half-applied by a caller that forgot one of them.
 */
export async function applyOwnershipChange(input: OwnershipChangeInput): Promise<OwnershipChangeResult> {
  const org = new Types.ObjectId(input.orgId);
  const performedBy = new Types.ObjectId(input.performedBy);

  // Leads already owned by the target are left alone: re-saving the same owner would add a
  // meaningless span to the history and a meaningless line to the timeline.
  const moving = input.targets.filter((lead) => String(lead.assignedTo ?? "") !== String(input.toUser ?? ""));
  if (moving.length === 0) {
    return { moved: 0, visitsMoved: 0, batch: input.batch ?? null };
  }

  const ids = moving.map((lead) => lead._id);
  const now = new Date();

  /*
   * Open site visits follow the lead. `SiteVisit.assignedTo` is its own required field, so
   * without this the new owner's calendar stays empty while the previous owner — who may
   * have left the company — is still the one expected at the site on Thursday.
   *
   * Completed and cancelled visits keep their original owner: they are a record of who
   * actually turned up, and commission is argued from them.
   */
  let visitsByLead = new Map<string, number>();
  let visitsMoved = 0;
  if (input.toUser) {
    const counts = await SiteVisit.aggregate<{ _id: Id; n: number }>([
      {
        $match: {
          organization: org,
          lead: { $in: ids },
          status: { $in: OPEN_VISIT_STATUSES },
          assignedTo: { $ne: input.toUser },
        },
      },
      { $group: { _id: "$lead", n: { $sum: 1 } } },
    ]);
    visitsByLead = new Map(counts.map((row) => [String(row._id), row.n]));
    visitsMoved = counts.reduce((sum, row) => sum + row.n, 0);

    if (visitsMoved > 0) {
      await SiteVisit.updateMany(
        {
          organization: org,
          lead: { $in: ids },
          status: { $in: OPEN_VISIT_STATUSES },
          assignedTo: { $ne: input.toUser },
        },
        { $set: { assignedTo: input.toUser } }
      );
    }
  }

  await Lead.updateMany({ _id: { $in: ids } }, { $set: { assignedTo: input.toUser } });

  // Close the spans these leads were in before opening their new ones, so exactly one span
  // per lead is ever left open.
  await LeadAssignment.updateMany(
    { lead: { $in: ids }, releasedAt: null },
    { $set: { releasedAt: now } }
  );

  await LeadAssignment.insertMany(
    moving.map((lead) => ({
      organization: org,
      lead: lead._id,
      fromUser: lead.assignedTo ?? null,
      toUser: input.toUser,
      type: input.type,
      reason: input.reason,
      batch: input.batch ?? null,
      visitsMoved: visitsByLead.get(String(lead._id)) ?? 0,
      assignedAt: now,
      releasedAt: null,
      performedBy,
    }))
  );

  await LeadActivity.insertMany(
    moving.map((lead) => {
      const visits = visitsByLead.get(String(lead._id)) ?? 0;
      const title = input.toUser
        ? lead.assignedTo
          ? `Reassigned to ${input.toUserName}`
          : `Assigned to ${input.toUserName}`
        : "Moved to the unassigned pool";
      return {
        lead: lead._id,
        type: "assignment_change",
        title: visits > 0 ? `${title} (${visits} open site visit${visits === 1 ? "" : "s"} moved too)` : title,
        description: [input.reason, input.note].filter(Boolean).join(" — ") || undefined,
        metadata: { oldAssignee: lead.assignedTo ?? null, newAssignee: input.toUser, remark: input.reason },
        performedBy,
      };
    })
  );

  /*
   * Tell the person who now holds them. This is the single funnel every ownership change
   * goes through — a manual assign, a bulk bar action, a whole book transferred off someone
   * being disabled — so notifying here covers all of them at once.
   *
   * One line per lead for a small move, one summary for a big one: a transfer of two hundred
   * leads is a single event to the person receiving it, and two hundred rows in their bell
   * would bury everything else they had not read yet.
   */
  if (input.toUser) {
    const single = moving.length === 1 ? moving[0] : null;
    // Named, not just "a lead": the whole value of the line is knowing which one without
    // having to open it. Only looked up in the single case, which is the common one.
    const named = single
      ? await Lead.findById(single._id).select("firstName lastName").lean<PersonRef>()
      : null;
    await notify({
      organization: input.orgId,
      recipients: [input.toUser],
      actor: input.performedBy,
      type: "lead_assigned",
      title: named
        ? `You've been given a lead: ${personName(named)}`
        : `${moving.length} leads have been assigned to you`,
      body: input.reason,
      entityId: single?._id,
    });
  }

  return { moved: moving.length, visitsMoved, batch: input.batch ?? null };
}

/**
 * Whether this change takes a lead away from somebody. Reassigning and unassigning both
 * do; giving an unowned lead its first owner does not. The distinction decides both which
 * permission is required and whether a reason has to be given.
 */
export function isTakingFromSomeone(targets: ChangeTarget[], toUser: Id | null): boolean {
  return targets.some((lead) => lead.assignedTo && String(lead.assignedTo) !== String(toUser ?? ""));
}

export function assertReassignAllowed(canReassign: boolean) {
  if (!canReassign) {
    throw new ApiError(
      403,
      "Taking a lead off someone needs the leads:reassign permission — you can only assign leads that nobody owns"
    );
  }
}

export function assertReasonGiven(reason?: string) {
  if (!reason || reason.trim().length === 0) {
    throw new ApiError(400, "Give a reason — this takes the lead away from whoever holds it now");
  }
}

/* ------------------------------------------------------------------ history */

/** The ownership trail of one lead, newest first. */
export async function listAssignments(orgId: string, leadId: string) {
  return LeadAssignment.find({ organization: orgId, lead: leadId })
    .populate("fromUser", "firstName lastName")
    .populate("toUser", "firstName lastName")
    .populate("performedBy", "firstName lastName")
    .sort({ assignedAt: -1 })
    .lean();
}

/* --------------------------------------------------------------------- undo */

/**
 * Puts a whole batch back where it came from.
 *
 * A lead whose owner changed *again* after the batch is skipped rather than forced back —
 * the later change was somebody's deliberate decision, and an undo that silently discarded
 * it would be a second mistake on top of the first.
 */
export async function undoBatch(orgId: string, performedBy: string, batchId: string) {
  const rows = await LeadAssignment.find({
    organization: orgId,
    batch: batchId,
    revertedAt: null,
  }).lean();

  if (rows.length === 0) {
    throw new ApiError(404, "That change has already been put back, or is too old to reverse");
  }

  const cutoff = Date.now() - UNDO_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  if (new Date(rows[0].assignedAt).getTime() < cutoff) {
    throw new ApiError(409, `Changes can only be put back within ${UNDO_WINDOW_DAYS} days`);
  }

  // Only leads still sitting where the batch left them may be reverted.
  const leads = await Lead.find({ _id: { $in: rows.map((r) => r.lead) }, organization: orgId })
    .select("_id assignedTo")
    .setOptions({ withDeleted: true })
    .lean<Array<{ _id: Id; assignedTo?: Id | null }>>();
  const currentOwner = new Map(leads.map((lead) => [String(lead._id), lead.assignedTo ?? null]));

  const revertable = rows.filter(
    (row) =>
      currentOwner.has(String(row.lead)) &&
      String(currentOwner.get(String(row.lead)) ?? "") === String(row.toUser ?? "")
  );
  if (revertable.length === 0) {
    throw new ApiError(409, "Every lead in that change has been reassigned since, so there is nothing to put back");
  }

  // Rows in one batch can have different previous owners — an exit transfer has one, a
  // bulk reassign across a mixed selection has many — so they go back one group at a time.
  const byPrevious = new Map<string, typeof revertable>();
  for (const row of revertable) {
    const key = String(row.fromUser ?? "");
    byPrevious.set(key, [...(byPrevious.get(key) ?? []), row]);
  }

  const undoBatchId = new Types.ObjectId();
  let moved = 0;
  let visitsMoved = 0;

  for (const [key, group] of byPrevious) {
    const previous = key ? await User.findById(key).select("firstName lastName").lean<PersonRef>() : null;
    const result = await applyOwnershipChange({
      orgId,
      performedBy,
      targets: group.map((row) => ({ _id: row.lead, assignedTo: row.toUser ?? null })),
      toUser: previous ? previous._id : null,
      toUserName: personName(previous),
      type: "undo",
      reason: "Reassignment put back",
      batch: undoBatchId,
    });
    moved += result.moved;
    visitsMoved += result.visitsMoved;
  }

  await LeadAssignment.updateMany(
    { _id: { $in: revertable.map((row) => row._id) } },
    { $set: { revertedAt: new Date() } }
  );

  const skipped = rows.length - revertable.length;
  return {
    moved,
    visitsMoved,
    skipped,
    message:
      skipped > 0
        ? `Put ${moved} lead(s) back — ${skipped} were reassigned since and were left alone`
        : `Put ${moved} lead(s) back`,
  };
}

/* ----------------------------------------------------------------- workload */

export interface Workload {
  user: { _id: string; name: string; status?: string } | null;
  leads: number;
  openVisits: number;
  followUpsDue: number;
}

/**
 * What one person is currently carrying. Read before disabling an account and before a
 * transfer, so the size of the handover is on screen instead of being discovered later.
 */
export async function getWorkload(orgId: string, userId: string): Promise<Workload> {
  const org = new Types.ObjectId(orgId);
  const user = new Types.ObjectId(userId);

  const [person, leads, openVisits, followUpsDue] = await Promise.all([
    User.findOne({ _id: userId, organization: orgId }).select("firstName lastName status").lean<PersonRef>(),
    // The schema-level soft-delete hook keeps recycled leads out of this count.
    Lead.countDocuments({ organization: org, assignedTo: user }),
    SiteVisit.countDocuments({ organization: org, assignedTo: user, status: { $in: OPEN_VISIT_STATUSES } }),
    Lead.countDocuments({ organization: org, assignedTo: user, nextFollowUp: { $ne: null, $lte: new Date() } }),
  ]);

  return {
    user: person ? { _id: String(person._id), name: personName(person), status: person.status } : null,
    leads,
    openVisits,
    followUpsDue,
  };
}

/* ----------------------------------------------------------------- transfer */

export interface TransferResult {
  moved: number;
  visitsMoved: number;
  batch: string | null;
  message: string;
}

/**
 * Hands one person's entire book to somebody else — the resignation case. Everything moves
 * in one audited batch so it reads as a single event in each lead's history and can be
 * reversed with one action if the wrong recipient was picked.
 *
 * `toUser` of null parks the leads in the unassigned pool instead, for when there is no
 * obvious successor yet. Open site visits cannot follow into the pool (a visit must have
 * an owner), so they stay put and the count is reported back.
 */
export async function transferBook(
  orgId: string,
  performedBy: string,
  fromUserId: string,
  body: { toUser?: string | null; reason: string }
): Promise<TransferResult> {
  if (body.toUser && body.toUser === fromUserId) {
    throw new ApiError(400, "Pick somebody other than the current owner");
  }

  const from = await User.findOne({ _id: fromUserId, organization: orgId })
    .select("firstName lastName")
    .lean<PersonRef>();
  if (!from) {
    throw new ApiError(404, "User not found");
  }
  const to = await assertAssignable(orgId, body.toUser ?? null);

  const targets = await Lead.find({ organization: orgId, assignedTo: from._id })
    .select("_id assignedTo")
    .lean<ChangeTarget[]>();

  if (targets.length === 0) {
    return { moved: 0, visitsMoved: 0, batch: null, message: `${personName(from)} has no leads to transfer` };
  }

  const batch = new Types.ObjectId();
  const result = await applyOwnershipChange({
    orgId,
    performedBy,
    targets,
    toUser: to ? to._id : null,
    toUserName: personName(to),
    type: "exit_transfer",
    reason: body.reason,
    batch,
  });

  const where = to ? `to ${personName(to)}` : "to the unassigned pool";
  return {
    moved: result.moved,
    visitsMoved: result.visitsMoved,
    batch: String(batch),
    message:
      result.visitsMoved > 0
        ? `Moved ${result.moved} lead(s) and ${result.visitsMoved} open site visit(s) from ${personName(from)} ${where}`
        : `Moved ${result.moved} lead(s) from ${personName(from)} ${where}`,
  };
}
