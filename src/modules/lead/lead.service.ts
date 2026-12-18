import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { Project } from "../../models/Project";
import { User } from "../../models/User";
import { SiteVisit, OPEN_VISIT_STATUSES } from "../../models/SiteVisit";
import { ApiError } from "../../utils/ApiError";
import { notify } from "../../utils/notify";
import { convertLeadToBuyer } from "../customer/customer.service";
import {
  assertStatusAllowed,
  defaultStatusKey,
  listStatuses,
  pipelineStatusKeys,
} from "../leadStatus/leadStatus.service";
import { assertAllowed } from "../vocabulary/vocabulary.service";
import { validateValues } from "../customField/customField.service";
import { createSiteVisit, completeVisitForLead } from "../siteVisit/siteVisit.service";
import { getSettings } from "../organization/orgSettings.service";
import {
  listAssignments as assignmentHistory,
  applyOwnershipChange,
  assertAssignable,
  assertReasonGiven,
  assertReassignAllowed,
  isTakingFromSomeone,
  personName,
} from "./assignment.service";
import { listVocabulary } from "../vocabulary/vocabulary.service";
import { toCsv, type CsvColumn } from "../../utils/csv";
import {
  assignLeadSchema,
  bulkActionSchema,
  changeStatusSchema,
  createActivitySchema,
  createLeadSchema,
  exportLeadsQuerySchema,
  listLeadsQuerySchema,
  softDeleteSchema,
  updateLeadSchema,
} from "./lead.validation";

/** Ceiling on one export. Large enough for a real download, small enough to stay in memory. */
const EXPORT_LIMIT = 5000;

function scoped(orgId: string, extra: Record<string, unknown> = {}) {
  return { organization: new Types.ObjectId(orgId), ...extra };
}

async function logActivity(input: {
  lead: Types.ObjectId | string;
  type: string;
  title: string;
  description?: string;
  metadata?: Record<string, unknown>;
  performedBy: string;
}) {
  await LeadActivity.create({
    lead: input.lead,
    type: input.type,
    title: input.title,
    description: input.description,
    metadata: input.metadata,
    performedBy: input.performedBy,
  });
}

/**
 * Attaches each lead's next still-open site visit.
 *
 * A join for the page rather than a field on the lead: a denormalised date would have to be
 * kept in step with every booking, reschedule, cancellation and completion, and the one that
 * drifts is the one on screen. Twenty-five ids against an indexed lookup costs one query.
 *
 * *Earliest* open visit, not the earliest future one — a slot that has passed while the visit
 * is still marked scheduled is precisely what someone scanning this column needs to see.
 */
async function withUpcomingVisits<T extends { _id: unknown }>(orgId: string, leads: T[]) {
  if (leads.length === 0) return leads;

  const visits = await SiteVisit.find({
    organization: orgId,
    lead: { $in: leads.map((lead) => lead._id) },
    status: { $in: OPEN_VISIT_STATUSES },
  })
    .select("lead scheduledDate status")
    .sort({ scheduledDate: 1 })
    .lean();

  const nextOf = new Map<string, { scheduledDate: Date; status: string }>();
  for (const visit of visits) {
    // Ascending, so the first one seen for a lead is the earliest.
    const key = String(visit.lead);
    if (!nextOf.has(key)) {
      nextOf.set(key, { scheduledDate: visit.scheduledDate, status: visit.status });
    }
  }

  return leads.map((lead) => ({ ...lead, upcomingVisit: nextOf.get(String(lead._id)) ?? null }));
}

export async function listLeads(
  orgId: string,
  query: z.infer<typeof listLeadsQuerySchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  const filter: Record<string, unknown> = { ...scoped(orgId), ...permissionFilter };

  if (query.status) filter.status = query.status;
  if (query.priority) filter.priority = query.priority;
  if (query.source) filter.source = query.source;
  if (query.project) filter.project = query.project;
  // An explicit assignedTo filter must not widen an ownOnly restriction.
  if (query.assignedTo && !permissionFilter.assignedTo) filter.assignedTo = query.assignedTo;
  if (query.startDate || query.endDate) {
    filter.createdAt = {
      ...(query.startDate ? { $gte: query.startDate } : {}),
      ...(query.endDate ? { $lte: query.endDate } : {}),
    };
  }
  if (query.statusChangedStart || query.statusChangedEnd) {
    filter.statusChangedAt = {
      ...(query.statusChangedStart ? { $gte: query.statusChangedStart } : {}),
      ...(query.statusChangedEnd ? { $lte: query.statusChangedEnd } : {}),
    };
  }
  if (query.search) {
    filter.$or = [
      { firstName: { $regex: query.search, $options: "i" } },
      { lastName: { $regex: query.search, $options: "i" } },
      { phone: { $regex: query.search, $options: "i" } },
      { email: { $regex: query.search, $options: "i" } },
    ];
  }

  const skip = (query.page - 1) * query.limit;
  const sort = query.sort || "-createdAt";

  // The recycle-bin view is the one place that needs deleted leads, so it opts out of the
  // schema-level filter and asks for them explicitly.
  const deletedOnly = Boolean(query.deletedOnly);
  if (deletedOnly) filter.isActive = false;

  const [leads, total] = await Promise.all([
    Lead.find(filter)
      .setOptions({ withDeleted: deletedOnly })
      .populate("project", "name slug")
      .populate("assignedTo", "firstName lastName email")
      .populate("deletedBy", "firstName lastName")
      .sort(sort)
      .skip(skip)
      .limit(query.limit)
      .lean(),
    Lead.countDocuments(filter).setOptions({ withDeleted: deletedOnly }),
  ]);

  return {
    leads: await withUpcomingVisits(orgId, leads),
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

export async function getLeadById(orgId: string, id: string, permissionFilter: Record<string, unknown> = {}) {
  const lead = await Lead.findOne({ _id: id, ...scoped(orgId), ...permissionFilter })
    .populate("project", "name slug city")
    .populate("assignedTo", "firstName lastName email")
    .populate("createdBy", "firstName lastName")
    .lean();
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }

  const activities = await LeadActivity.find({ lead: lead._id })
    .populate("performedBy", "firstName lastName")
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  return { ...lead, activities };
}

/** Same phone or email inside the org — surfaced as a warning, not a hard block. */
export async function findDuplicates(orgId: string, phone?: string, email?: string) {
  const or: Record<string, unknown>[] = [];
  if (phone) or.push({ phone });
  if (email) or.push({ email: email.toLowerCase() });
  if (or.length === 0) return [];

  // Orgs that re-market to old enquiries don't want a three-year-old lead flagged as a
  // duplicate; a window of 0 keeps the original "match forever" behaviour.
  const { duplicateWindowDays } = await getSettings(orgId);
  const window =
    duplicateWindowDays > 0
      ? { createdAt: { $gte: new Date(Date.now() - duplicateWindowDays * 86_400_000) } }
      : {};

  return Lead.find({ ...scoped(orgId), ...window, $or: or })
    .select("firstName lastName phone email status assignedTo createdAt")
    .populate("assignedTo", "firstName lastName")
    .limit(10)
    .lean();
}

/**
 * Checks any supplied source/priority against the org's own configured pick-lists, and
 * enforces a contact on the sources that need one.
 *
 * A lead from a broker or a referral came through a person, and without their name the
 * record cannot answer the only question anyone asks of it later — who to thank, and who to
 * pay. Which sources need one is the organization's own flag rather than a hardcoded list
 * of keys, so a channel they invented ("loan agent", "society RM") behaves the same way.
 */
async function assertVocabulary(
  orgId: string,
  values: {
    source?: string;
    priority?: string;
    referrer?: { name?: string | null; phone?: string | null };
    interestedTypes?: string[];
  }
) {
  if (values.source) {
    const entry = await assertAllowed(orgId, "lead_source", values.source);
    if (entry.requiresContact) {
      const name = values.referrer?.name?.trim();
      const phone = values.referrer?.phone?.trim();
      if (!name || !phone) {
        throw new ApiError(
          400,
          `A "${entry.label}" lead needs the name and number of whoever sent it`
        );
      }
    }
  }
  if (values.priority) await assertAllowed(orgId, "lead_priority", values.priority);
  if (values.interestedTypes) {
    // Sequential so the error names the first bad key rather than whichever lost the race —
    // same reasoning as the project types these are drawn from.
    for (const key of values.interestedTypes) {
      await assertAllowed(orgId, "project_type", key);
    }
  }
}

/** The same type twice is one type; a blank one is none. Order is the user's, so first wins. */
function normaliseKeys(values: string[]): string[] {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));
}

/**
 * Locality names, tidied.
 *
 * Case-insensitive de-duplication: a rep typing "Whitefield" onto a lead that already says
 * "whitefield" means the same place, and two spellings of one area make the list unreadable
 * and any future grouping wrong.
 */
function normaliseLocations(values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    if (!seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  }
  return Array.from(seen.values());
}

/** Blank strings from a cleared form mean "no referrer", not an empty one. */
/** "Priya Nair", or just "Priya" — whatever the lead actually gave us. */
function leadDisplayName(lead: { firstName: string; lastName?: string | null }): string {
  return `${lead.firstName} ${lead.lastName ?? ""}`.trim();
}

function cleanReferrer(referrer?: { name?: string | null; phone?: string | null }) {
  const name = referrer?.name?.trim();
  const phone = referrer?.phone?.trim();
  if (!name && !phone) return undefined;
  return { name: name || undefined, phone: phone || undefined };
}

/**
 * A lead entering a lost stage has to say why, picked from the org's own list.
 *
 * Without this the lost report is a count and nothing else — "we lost 240 leads" is not a
 * finding, "94 of them on budget" is. The free-text note stays optional except on reasons
 * flagged as needing one, since a report where a third of the rows read "Other" answers
 * nothing either.
 */
async function resolveLostReason(
  orgId: string,
  stage: string,
  body: { lostReasonKey?: string; lostReason?: string }
): Promise<{ key: string | null; note?: string }> {
  if (stage !== "lost") {
    // Moving back out of a lost stage clears the reason rather than leaving a stale one.
    return { key: null, note: undefined };
  }

  if (!body.lostReasonKey) {
    throw new ApiError(400, "Pick a reason — a lost lead with no reason cannot be reported on");
  }

  const entry = await assertAllowed(orgId, "lead_lost_reason", body.lostReasonKey);
  const note = body.lostReason?.trim();
  if (entry.requiresNote && !note) {
    throw new ApiError(400, `"${entry.label}" needs a line explaining what actually happened`);
  }

  return { key: entry.key, note };
}

async function assertRefsInOrg(orgId: string, projectId?: string | null, userId?: string | null, currentAssignee?: Types.ObjectId | null) {
  if (projectId) {
    const ok = await Project.exists({ _id: projectId, organization: orgId });
    if (!ok) throw new ApiError(400, "Project does not exist in this organization");
  }
  // Delegated so the "is this person still able to log in" rule lives in one place.
  await assertAssignable(orgId, userId, currentAssignee);
}

export async function createLead(orgId: string, createdBy: string, body: z.infer<typeof createLeadSchema>) {
  await assertRefsInOrg(orgId, body.project || null, body.assignedTo || null);

  // An explicit starting status must belong to this org's pipeline; otherwise take its default.
  const status = body.status ? (await assertStatusAllowed(orgId, body.status)).key : await defaultStatusKey(orgId);
  await assertVocabulary(orgId, {
    source: body.source,
    priority: body.priority,
    referrer: body.referrer,
    interestedTypes: body.interestedTypes,
  });
  const customFields = await validateValues(orgId, "lead", body.customFields);

  const lead = await Lead.create({
    ...body,
    ...(body.interestedTypes ? { interestedTypes: normaliseKeys(body.interestedTypes) } : {}),
    ...(body.bhk ? { bhk: Array.from(new Set(body.bhk)).sort((a, b) => a - b) } : {}),
    ...(body.facing ? { facing: normaliseKeys(body.facing) } : {}),
    ...(body.interestedLocations ? { interestedLocations: normaliseLocations(body.interestedLocations) } : {}),
    referrer: cleanReferrer(body.referrer),
    status,
    customFields,
    email: body.email || undefined,
    project: body.project || null,
    assignedTo: body.assignedTo || null,
    organization: orgId,
    createdBy,
  });

  await logActivity({
    lead: lead._id,
    type: "note",
    title: "Lead created",
    description: `Source: ${body.source}`,
    performedBy: createdBy,
  });

  // Opens the first span in the ownership ledger, so a lead's history starts where the
  // lead does rather than at whatever the first reassignment happened to be.
  if (lead.assignedTo) {
    const owner = await assertAssignable(orgId, String(lead.assignedTo));
    await applyOwnershipChange({
      orgId,
      performedBy: createdBy,
      targets: [{ _id: lead._id, assignedTo: null }],
      toUser: lead.assignedTo,
      toUserName: personName(owner),
      type: "initial",
    });
  }

  return lead;
}

export async function updateLead(
  orgId: string,
  // Kept for signature symmetry with the other mutators; nothing here is attributed now
  // that status moves (the only audited change on this path) went to changeStatus.
  _performedBy: string,
  id: string,
  body: z.infer<typeof updateLeadSchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  const lead = await Lead.findOne({ _id: id, ...scoped(orgId), ...permissionFilter });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }

  await assertRefsInOrg(orgId, body.project || null, null);
  /*
   * The values *after* this edit, not the ones it happened to include. Editing a broker lead
   * without touching its source would otherwise be a way to clear the broker's name, which
   * is exactly the state the rule exists to prevent.
   */
  await assertVocabulary(orgId, {
    source: body.source ?? lead.source,
    priority: body.priority,
    referrer: body.referrer !== undefined ? body.referrer : (lead.referrer ?? undefined),
    interestedTypes: body.interestedTypes,
  });

  // Neither `status` nor `assignedTo` is part of updateLeadSchema. Stage moves go through
  // changeStatus and ownership through assignLead, both of which demand a reason — a
  // general edit that could quietly do either would be the one path that loses it.
  const { project, customFields, referrer, interestedTypes, interestedLocations, bhk, facing, ...rest } = body;

  if (project !== undefined) lead.project = project ? new Types.ObjectId(project) : null;
  if (referrer !== undefined) lead.set("referrer", cleanReferrer(referrer));
  // Deduped on write, so what is stored is what the filters and any grouping later read back.
  if (interestedTypes !== undefined) lead.set("interestedTypes", normaliseKeys(interestedTypes));
  // Ascending, so "2, 3 BHK" reads the same however the rep clicked them.
  if (bhk !== undefined) lead.set("bhk", Array.from(new Set(bhk)).sort((a, b) => a - b));
  if (facing !== undefined) lead.set("facing", normaliseKeys(facing));
  if (interestedLocations !== undefined) {
    lead.set("interestedLocations", normaliseLocations(interestedLocations));
  }
  Object.assign(lead, rest);

  // Merged rather than replaced: an edit form that only renders active fields would
  // otherwise wipe values captured under fields since retired.
  if (customFields !== undefined) {
    const clean = await validateValues(orgId, "lead", customFields, { partial: true });
    lead.customFields = { ...(lead.customFields as Record<string, unknown>), ...clean };
    lead.markModified("customFields");
  }

  await lead.save();

  return lead;
}

export async function changeStatus(
  orgId: string,
  performedBy: string,
  id: string,
  body: z.infer<typeof changeStatusSchema>,
  permissionFilter: Record<string, unknown> = {},
  canConvert = false
) {
  const lead = await Lead.findOne({ _id: id, ...scoped(orgId), ...permissionFilter });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }

  const target = await assertStatusAllowed(orgId, body.status);
  const oldStatus = lead.status;
  const oldPriority = lead.priority;

  const statusChanged = oldStatus !== target.key;
  const priorityChanged = Boolean(body.priority) && body.priority !== oldPriority;

  // Same stage *and* same priority is a no-op. Same stage with a new priority is not — it
  // is the "they went cold on the call" case, and it has to be allowed through here so the
  // reason travels with it.
  if (!statusChanged && !priorityChanged) {
    throw new ApiError(400, `Lead is already at "${target.label}" on the same priority`);
  }

  const priorityEntry = priorityChanged
    ? await assertAllowed(orgId, "lead_priority", body.priority as string)
    : null;

  /*
   * Stages the org has marked as booking a visit have to actually book one. Before this,
   * moving a lead to "Site visit scheduled" asked for a remark and nothing else — the visit
   * existed as a sentence somebody typed, never reached the calendar, and nobody was
   * expected anywhere.
   *
   * The booking is made *before* the status is saved: if the slot clashes or the host is
   * busy, the lead should stay where it was rather than sit in a stage whose whole meaning
   * is a visit that does not exist.
   */
  let bookedVisit: Awaited<ReturnType<typeof createSiteVisit>> | null = null;
  // Only on the way *into* the stage. Dropping the priority of a lead already sitting in
  // "Site visit scheduled" must not demand a second booking.
  if (target.schedulesVisit && statusChanged) {
    if (!body.visit) {
      throw new ApiError(
        400,
        `"${target.label}" books a site visit — give the date, project and who is taking them`
      );
    }
    bookedVisit = await createSiteVisit(orgId, performedBy, { ...body.visit, lead: String(lead._id) });
  }

  /*
   * The mirror image: a stage that means "the visit happened" closes the open one off.
   * Without this the calendar keeps showing it as still scheduled and it counts as overdue
   * forever, while the lead says it is done — two records disagreeing about one afternoon.
   *
   * A lead with nothing booked is not an error. Plenty of visits are walk-ins nobody
   * scheduled, and refusing the stage move over a missing calendar entry would be worse
   * than recording the stage without one.
   */
  let closedVisit: Awaited<ReturnType<typeof completeVisitForLead>> = null;
  if (target.completesVisit && statusChanged) {
    closedVisit = await completeVisitForLead(orgId, performedBy, String(lead._id), body.remark);
  }

  // Resolve the previous status to its label too, so the timeline still reads correctly
  // after an org renames a stage.
  const statuses = await listStatuses(orgId);
  const oldLabel = statuses.find((s) => s.key === oldStatus)?.label ?? oldStatus;

  const lost = statusChanged
    ? await resolveLostReason(orgId, target.stage, body)
    : { key: lead.lostReasonKey ?? null, note: lead.lostReason };

  /*
   * Requirement captured on the call. Only ever fills blanks — the dialog offers it when the
   * lead has nothing on file, and treating it as a merge means a slow round trip can never
   * overwrite something the rep typed on the edit form in the meantime.
   */
  if (body.requirement) {
    const req = body.requirement;
    if (req.interestedTypes?.length && !lead.interestedTypes?.length) {
      for (const key of req.interestedTypes) await assertAllowed(orgId, "project_type", key);
      lead.set("interestedTypes", normaliseKeys(req.interestedTypes));
    }
    if (req.bhk?.length && !lead.bhk?.length) {
      lead.set("bhk", Array.from(new Set(req.bhk)).sort((a, b) => a - b));
    }
    if (req.interestedLocations?.length && !lead.interestedLocations?.length) {
      lead.set("interestedLocations", normaliseLocations(req.interestedLocations));
    }
  }

  lead.status = target.key;
  if (priorityEntry) lead.priority = priorityEntry.key;
  if (statusChanged) {
    lead.lostReasonKey = lost.key;
    lead.lostReason = lost.note;
    // Only on an actual stage move. A priority-only change must not reset the clock on how
    // long the lead has been sitting where it is.
    lead.statusChangedAt = new Date();
  }
  // First move out of the org's default stage counts as first contact.
  if (target.stage === "open" && !lead.lastContactedAt) lead.lastContactedAt = new Date();
  await lead.save();

  // The title says what actually changed, so a priority-only move doesn't read as a stage
  // move that went nowhere.
  const priorities = priorityChanged ? await listVocabulary(orgId, "lead_priority") : [];
  const oldPriorityLabel = priorities.find((p) => p.key === oldPriority)?.label ?? oldPriority;
  const parts: string[] = [];
  if (statusChanged) parts.push(`${oldLabel} → ${target.label}`);
  if (priorityEntry) parts.push(`Priority ${oldPriorityLabel} → ${priorityEntry.label}`);

  await logActivity({
    lead: lead._id,
    type: "status_change",
    title: parts.join(" · "),
    description: body.remark,
    metadata: {
      oldStatus,
      newStatus: target.key,
      remark: body.remark,
      ...(priorityEntry ? { oldPriority, newPriority: priorityEntry.key } : {}),
      ...(lost.key ? { lostReasonKey: lost.key } : {}),
    },
    performedBy,
  });

  /*
   * Tell the people who care that it moved — the person working the lead, and the person who
   * first entered it. `notify` drops whoever performed the change, so moving your own lead
   * never notifies you, and a lead you both own and created still produces one line.
   *
   * Not sent to admins: they can move any lead in the organization, and a stage change on
   * every lead in the company would make the bell useless within a day. The full history is
   * on the lead's own timeline, where it belongs.
   */
  await notify({
    organization: orgId,
    recipients: [lead.assignedTo, lead.createdBy],
    actor: performedBy,
    type: "lead_status_changed",
    title: `${leadDisplayName(lead)} — ${parts.join(" · ")}`,
    body: body.remark,
    entityId: lead._id,
  });

  /*
   * A won stage offers to make the buyer. Deliberately after the save: the stage move is the
   * thing the salesperson asked for, and a refusal here — no permission, a duplicate, a buyer
   * id that does not resolve — must not undo a status change that already succeeded and is
   * already on the timeline.
   */
  let convertedBuyer: Awaited<ReturnType<typeof convertLeadToBuyer>> | null = null;
  if (target.convertsToBuyer && statusChanged && body.buyer && !lead.convertedToCustomer) {
    if (!canConvert) {
      throw new ApiError(403, "Turning a lead into a buyer needs the leads:convert permission");
    }
    convertedBuyer = await convertLeadToBuyer(orgId, performedBy, String(lead._id), {
      link: body.buyer.link,
    });
    await logActivity({
      lead: lead._id,
      type: "note",
      title: body.buyer.link ? "Linked to an existing buyer" : "Converted to a buyer",
      metadata: { customer: convertedBuyer._id },
      performedBy,
    });
  }

  // Returned so the caller can jump straight to the visit it just created or closed.
  return Object.assign(
    lead,
    bookedVisit ? { bookedVisit } : {},
    closedVisit ? { closedVisit } : {},
    convertedBuyer ? { convertedBuyer } : {}
  );
}

/**
 * Moves one lead's ownership. Both halves of the guard live here rather than in the route,
 * because whether this is an assignment or a reassignment depends on the lead's current
 * owner — which the route can't know without loading it.
 */
export async function assignLead(
  orgId: string,
  performedBy: string,
  id: string,
  body: z.infer<typeof assignLeadSchema>,
  canReassign: boolean
) {
  const lead = await Lead.findOne({ _id: id, ...scoped(orgId) });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }

  const toUser = body.assignedTo ? new Types.ObjectId(body.assignedTo) : null;
  const targets = [{ _id: lead._id, assignedTo: lead.assignedTo ?? null }];

  if (isTakingFromSomeone(targets, toUser)) {
    assertReassignAllowed(canReassign);
    assertReasonGiven(body.reason);
  }

  const assignee = await assertAssignable(orgId, body.assignedTo, lead.assignedTo);

  await applyOwnershipChange({
    orgId,
    performedBy,
    targets,
    toUser,
    toUserName: personName(assignee),
    type: "manual",
    reason: body.reason,
    note: body.note,
  });

  return Lead.findById(lead._id);
}

/** The ownership trail of one lead — who held it, from when, and why it moved. */
export async function listAssignmentHistory(orgId: string, leadId: string) {
  const lead = await Lead.findOne({ _id: leadId, ...scoped(orgId) }).select("_id").lean();
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }
  return assignmentHistory(orgId, leadId);
}

/**
 * Soft delete. The lead leaves every list, count, pipeline and report but keeps its
 * timeline — a hard delete would erase the call history and rewrite past source numbers.
 */
export async function deleteLead(
  orgId: string,
  performedBy: string,
  id: string,
  body: z.infer<typeof softDeleteSchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  // Ownership-scoped like every other write. Without it a role limited to its own leads but
  // holding leads:delete could bin any lead in the organization by id alone — including ones
  // it is not allowed to open.
  const lead = await Lead.findOne({ _id: id, ...scoped(orgId), ...permissionFilter });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }
  if (lead.convertedToCustomer) {
    throw new ApiError(409, "This lead has been converted to a buyer and cannot be removed");
  }

  lead.isActive = false;
  lead.deletedAt = new Date();
  lead.deletedBy = new Types.ObjectId(performedBy);
  lead.deleteReason = body.reason;
  await lead.save();

  await logActivity({
    lead: lead._id,
    type: "note",
    title: "Lead moved to the recycle bin",
    description: body.reason,
    performedBy,
  });
  return lead;
}

export async function restoreLead(
  orgId: string,
  performedBy: string,
  id: string,
  permissionFilter: Record<string, unknown> = {}
) {
  // findOne is hooked to live leads only, so restoring has to opt out to see the record.
  const lead = await Lead.findOne({ _id: id, ...scoped(orgId), ...permissionFilter }).setOptions({
    withDeleted: true,
  });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }
  if (lead.isActive !== false) {
    throw new ApiError(409, "This lead is not deleted");
  }

  lead.isActive = true;
  lead.deletedAt = null;
  lead.deletedBy = null;
  lead.deleteReason = undefined;
  await lead.save();

  await logActivity({ lead: lead._id, type: "note", title: "Lead restored", performedBy });
  return lead;
}

/**
 * Leads grouped by pipeline stage for the kanban board. Columns come from the org's own
 * open statuses, in its configured order — won/lost stages stay off the board.
 */
export async function getPipeline(orgId: string, permissionFilter: Record<string, unknown> = {}) {
  const [stages, statuses] = await Promise.all([pipelineStatusKeys(orgId), listStatuses(orgId)]);
  const labelFor = new Map(statuses.map((s) => [s.key, s]));

  const leads = await Lead.find({ ...scoped(orgId), status: { $in: stages }, ...permissionFilter })
    .populate("project", "name")
    .populate("assignedTo", "firstName lastName")
    .sort({ updatedAt: -1 })
    .limit(400)
    .lean();

  return stages.map((status) => {
    const stageLeads = leads.filter((l) => l.status === status);
    return {
      status,
      label: labelFor.get(status)?.label ?? status,
      color: labelFor.get(status)?.color ?? "#2563eb",
      count: stageLeads.length,
      value: stageLeads.reduce((sum, l) => sum + (l.budget?.max ?? 0), 0),
      leads: stageLeads,
    };
  });
}

export async function listActivities(
  orgId: string,
  leadId: string,
  permissionFilter: Record<string, unknown> = {}
) {
  // The read scope, not the write one: a creator watching a reassigned lead may follow its
  // timeline. What they may not do is read the timeline of a lead they never had.
  const lead = await Lead.exists({ _id: leadId, ...scoped(orgId), ...permissionFilter });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }
  return LeadActivity.find({ lead: leadId })
    .populate("performedBy", "firstName lastName")
    .sort({ createdAt: -1 })
    .lean();
}

export async function createActivity(
  orgId: string,
  performedBy: string,
  leadId: string,
  body: z.infer<typeof createActivitySchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  // Scoped like every other write: a lead the caller may see but not act on is a 404 here,
  // the same answer they get for a lead in another organization.
  const lead = await Lead.findOne({ _id: leadId, ...scoped(orgId), ...permissionFilter });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }

  const activity = await LeadActivity.create({
    lead: lead._id,
    type: body.type,
    title: body.title,
    description: body.description,
    metadata: { callDuration: body.callDuration, callType: body.callType },
    performedBy,
  });

  // Logging contact activity keeps the lead's follow-up state current.
  if (["call", "email", "whatsapp", "meeting"].includes(body.type)) {
    lead.lastContactedAt = new Date();
  }
  if (body.nextFollowUp !== undefined) {
    lead.nextFollowUp = body.nextFollowUp;
  }
  await lead.save();

  return activity;
}

/* --------------------------------------------------------------- bulk work */

/**
 * Narrows a caller-supplied id list to leads they may actually act on. A sales exec with
 * `ownOnly` who posts someone else's ids gets them dropped here rather than acted on, so
 * the bulk endpoints can't be used to sidestep row-level scoping.
 */
async function resolveTargets(orgId: string, ids: string[], permissionFilter: Record<string, unknown>) {
  const leads = await Lead.find({ _id: { $in: ids }, ...scoped(orgId), ...permissionFilter })
    .select("_id status assignedTo priority source project convertedToCustomer")
    .lean();
  if (leads.length === 0) {
    throw new ApiError(404, "None of those leads are available to you");
  }
  return leads;
}

export interface BulkResult {
  matched: number;
  updated: number;
  skipped: number;
  message: string;
  /** Set by the ownership actions — the handle the caller needs to put the change back. */
  batch?: string | null;
}

/**
 * Applies one action to many leads. Every branch writes a timeline entry per lead, exactly
 * as the single-lead path does — a bulk edit that left no history would be the easiest way
 * to lose track of who changed what.
 */
export async function bulkAction(
  orgId: string,
  performedBy: string,
  body: z.infer<typeof bulkActionSchema>,
  permissionFilter: Record<string, unknown> = {},
  canReassign = false
): Promise<BulkResult> {
  const targets = await resolveTargets(orgId, body.ids, permissionFilter);
  const ids = targets.map((l) => l._id);
  const skipped = body.ids.length - targets.length;

  switch (body.action) {
    case "assign":
    case "unassign": {
      const toUser = body.action === "assign" ? new Types.ObjectId(body.assignedTo) : null;

      // A selection normally mixes leads that nobody owns with leads somebody does. The
      // moment even one of them belongs to a colleague, this is a reassignment and needs
      // both the permission and the reason that a single reassignment needs.
      if (isTakingFromSomeone(targets, toUser)) {
        assertReassignAllowed(canReassign);
        assertReasonGiven(body.reason);
      }

      const assignee = body.action === "assign" ? await assertAssignable(orgId, body.assignedTo) : null;
      const batch = new Types.ObjectId();

      const result = await applyOwnershipChange({
        orgId,
        performedBy,
        targets,
        toUser,
        toUserName: personName(assignee),
        type: "bulk",
        reason: body.reason,
        note: body.action === "assign" ? body.note : undefined,
        batch,
      });

      const where = assignee ? `to ${personName(assignee)}` : "to the unassigned pool";
      const visits = result.visitsMoved > 0
        ? ` — ${result.visitsMoved} open site visit(s) moved too`
        : "";
      return {
        matched: targets.length,
        updated: result.moved,
        // Leads already owned by the target aren't an error; nothing needed doing.
        skipped: skipped + (targets.length - result.moved),
        message: `Moved ${result.moved} lead(s) ${where}${visits}`,
        batch: result.moved > 0 ? String(batch) : null,
      };
    }

    case "status": {
      const target = await assertStatusAllowed(orgId, body.status);

      // A stage that books a visit needs a date, a project and a host *per lead*, which a
      // bulk action cannot collect. Refusing is better than moving fifty leads into a stage
      // that claims a visit is booked when none is.
      if (target.schedulesVisit) {
        throw new ApiError(
          400,
          `"${target.label}" books a site visit, so each lead needs its own date and host — move them one at a time`
        );
      }

      const statuses = await listStatuses(orgId);
      const labelFor = new Map(statuses.map((s) => [s.key, s.label]));
      // A lead already at the target stage is a no-op, not an error — selecting a whole
      // page and moving it is a normal thing to do.
      const moving = targets.filter((lead) => lead.status !== target.key);

      // One reason covers the whole selection — a bulk move to "Lost" is one decision.
      const lost = await resolveLostReason(orgId, target.stage, body);

      if (moving.length > 0) {
        await Lead.updateMany(
          { _id: { $in: moving.map((l) => l._id) } },
          {
            $set: {
              status: target.key,
              lostReasonKey: lost.key,
              lostReason: lost.note,
              statusChangedAt: new Date(),
            },
          }
        );
        await LeadActivity.insertMany(
          moving.map((lead) => ({
            lead: lead._id,
            type: "status_change",
            title: `${labelFor.get(lead.status) ?? lead.status} -> ${target.label}`,
            description: body.remark,
            metadata: {
              oldStatus: lead.status,
              newStatus: target.key,
              remark: body.remark,
              ...(lost.key ? { lostReasonKey: lost.key } : {}),
            },
            performedBy,
          }))
        );
      }
      return {
        matched: targets.length,
        updated: moving.length,
        skipped: skipped + (targets.length - moving.length),
        message: `Moved ${moving.length} lead(s) to ${target.label}`,
      };
    }

    case "priority":
    case "source": {
      const kind = body.action === "priority" ? "lead_priority" : "lead_source";
      const value = body.action === "priority" ? body.priority : body.source;
      const entry = await assertAllowed(orgId, kind, value);

      await Lead.updateMany({ _id: { $in: ids } }, { $set: { [body.action]: value } });
      await LeadActivity.insertMany(
        targets.map((lead) => ({
          lead: lead._id,
          type: "note",
          title: `${body.action === "priority" ? "Priority" : "Source"} set to ${entry.label}`,
          performedBy,
        }))
      );
      return {
        matched: targets.length,
        updated: targets.length,
        skipped,
        message: `Updated ${targets.length} lead(s) to ${entry.label}`,
      };
    }

    case "project": {
      await assertRefsInOrg(orgId, body.project, null);
      const project = body.project ? await Project.findById(body.project).select("name").lean() : null;

      await Lead.updateMany(
        { _id: { $in: ids } },
        { $set: { project: body.project ? new Types.ObjectId(body.project) : null } }
      );
      await LeadActivity.insertMany(
        targets.map((lead) => ({
          lead: lead._id,
          type: "note",
          title: project ? `Interest set to ${project.name}` : "Project interest cleared",
          performedBy,
        }))
      );
      return {
        matched: targets.length,
        updated: targets.length,
        skipped,
        message: project
          ? `Moved ${targets.length} lead(s) to ${project.name}`
          : `Cleared the project on ${targets.length} lead(s)`,
      };
    }

    case "delete": {
      // Converted leads are the other half of a buyer record and are never removable,
      // in bulk or otherwise.
      const removable = targets.filter((lead) => !lead.convertedToCustomer);
      if (removable.length === 0) {
        throw new ApiError(409, "Every selected lead has been converted to a buyer and cannot be removed");
      }

      await Lead.updateMany(
        { _id: { $in: removable.map((l) => l._id) } },
        {
          $set: {
            isActive: false,
            deletedAt: new Date(),
            deletedBy: new Types.ObjectId(performedBy),
            deleteReason: body.reason,
          },
        }
      );
      await LeadActivity.insertMany(
        removable.map((lead) => ({
          lead: lead._id,
          type: "note",
          title: "Lead moved to the recycle bin",
          description: body.reason,
          performedBy,
        }))
      );
      return {
        matched: targets.length,
        updated: removable.length,
        skipped: skipped + (targets.length - removable.length),
        message: `Moved ${removable.length} lead(s) to the recycle bin`,
      };
    }
  }
}

/* ------------------------------------------------------------------ export */

/**
 * CSV of the whole filtered set, not the page on screen. Labels are resolved to what the
 * org calls them, so the file reads the same as the table rather than leaking internal keys.
 */
export async function exportLeads(
  orgId: string,
  query: z.infer<typeof exportLeadsQuerySchema>,
  permissionFilter: Record<string, unknown> = {}
): Promise<string> {
  const [statuses, sources, priorities] = await Promise.all([
    listStatuses(orgId),
    listVocabulary(orgId, "lead_source"),
    listVocabulary(orgId, "lead_priority"),
  ]);
  const label = (list: Array<{ key: string; label: string }>, key?: string | null) =>
    key ? (list.find((e) => e.key === key)?.label ?? key) : "";

  // Reuse listLeads so the export can never drift from what the table shows. A selection
  // of specific ids narrows it further - "download what I ticked".
  const selected = query.ids?.split(",").filter(Boolean) ?? [];
  const { leads } = await listLeads(
    orgId,
    { ...query, page: 1, limit: EXPORT_LIMIT },
    { ...permissionFilter, ...(selected.length > 0 ? { _id: { $in: selected } } : {}) }
  );

  type Row = (typeof leads)[number];
  const ref = (value: unknown): string => {
    const person = value as { firstName?: string; lastName?: string } | null;
    return person?.firstName ? `${person.firstName} ${person.lastName ?? ""}`.trim() : "";
  };
  const date = (value: unknown): string =>
    value ? new Date(value as string).toISOString().slice(0, 10) : "";

  const columns: CsvColumn<Row>[] = [
    { header: "Name", value: (l) => `${l.firstName} ${l.lastName ?? ""}`.trim() },
    { header: "Phone", value: (l) => l.phone },
    { header: "Alternate phone", value: (l) => l.alternatePhone },
    { header: "Email", value: (l) => l.email },
    { header: "Status", value: (l) => label(statuses, l.status) },
    { header: "Priority", value: (l) => label(priorities, l.priority) },
    { header: "Source", value: (l) => label(sources, l.source) },
    { header: "Source detail", value: (l) => l.sourceDetail },
    { header: "Project", value: (l) => (l.project as { name?: string } | null)?.name ?? "" },
    { header: "Owner", value: (l) => ref(l.assignedTo) },
    { header: "Budget min", value: (l) => l.budget?.min },
    { header: "Budget max", value: (l) => l.budget?.max },
    { header: "Score", value: (l) => l.score },
    { header: "Tags", value: (l) => (l.tags ?? []).join("; ") },
    { header: "Next follow-up", value: (l) => date(l.nextFollowUp) },
    { header: "Last contacted", value: (l) => date(l.lastContactedAt) },
    { header: "Created", value: (l) => date(l.createdAt) },
    { header: "Status updated", value: (l) => date(l.statusChangedAt) },
    { header: "Notes", value: (l) => l.notes },
  ];

  return toCsv(leads, columns);
}
