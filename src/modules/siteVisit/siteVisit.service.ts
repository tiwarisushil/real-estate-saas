import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { Project } from "../../models/Project";
import { Property } from "../../models/Property";
import { SiteVisit, VISIT_TRANSITIONS, type VisitStatus, OPEN_VISIT_STATUSES } from "../../models/SiteVisit";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import { publicUrl, removeUpload } from "../../middleware/upload";
import {
  createSiteVisitSchema,
  listSiteVisitsQuerySchema,
  transitionSchema,
  updateSiteVisitSchema,
} from "./siteVisit.validation";

/**
 * Photos per visit. A cap rather than none: these are evidence that the meeting happened —
 * the customer at the site, who came with them, the unit they were shown — not a gallery,
 * and every one of them is a file somebody has to store and load on a phone connection.
 */
export const MAX_VISIT_PHOTOS = 8;

const POPULATE = [
  // `withDeleted`: a populated reference is describing history, not listing live
  // records. Without it, soft-deleting a lead would leave its past visits showing no
  // visitor at all.
  { path: "lead", select: "firstName lastName phone email status", options: { withDeleted: true } },
  { path: "project", select: "name slug city address" },
  { path: "properties", select: "unitNumber block propertyType" },
  { path: "assignedTo", select: "firstName lastName email" },
  { path: "createdBy", select: "firstName lastName" },
] as const;

function scoped(orgId: string, extra: Record<string, unknown> = {}) {
  return { organization: new Types.ObjectId(orgId), ...extra };
}

/** Every reference on a visit has to belong to the same organization. */
async function assertRefsInOrg(
  orgId: string,
  refs: { lead?: string | null; project?: string | null; assignedTo?: string | null; properties?: string[] }
) {
  if (refs.lead) {
    const ok = await Lead.exists({ _id: refs.lead, organization: orgId });
    if (!ok) throw new ApiError(400, "That lead does not exist in this organization");
  }
  if (refs.project) {
    const ok = await Project.exists({ _id: refs.project, organization: orgId });
    if (!ok) throw new ApiError(400, "That project does not exist in this organization");
  }
  if (refs.assignedTo) {
    const ok = await User.exists({ _id: refs.assignedTo, organization: orgId });
    if (!ok) throw new ApiError(400, "That team member does not exist in this organization");
  }
  if (refs.properties?.length) {
    const count = await Property.countDocuments({
      _id: { $in: refs.properties },
      organization: orgId,
      ...(refs.project ? { project: refs.project } : {}),
    });
    if (count !== refs.properties.length) {
      throw new ApiError(400, "Some of those units do not belong to this project");
    }
  }
}

async function findVisit(orgId: string, id: string, permissionFilter: Record<string, unknown> = {}) {
  const visit = await SiteVisit.findOne({ _id: id, ...scoped(orgId), ...permissionFilter });
  if (!visit) {
    throw new ApiError(404, "Site visit not found");
  }
  return visit;
}

export async function listSiteVisits(
  orgId: string,
  query: z.infer<typeof listSiteVisitsQuerySchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  const filter: Record<string, unknown> = { ...scoped(orgId), ...permissionFilter };
  if (query.status) filter.status = query.status;
  if (query.project) filter.project = query.project;
  if (query.lead) filter.lead = query.lead;
  if (query.openOnly) filter.status = { $in: OPEN_VISIT_STATUSES };
  // An explicit assignedTo filter must not widen a row-level restriction.
  if (query.assignedTo && !permissionFilter.assignedTo) filter.assignedTo = query.assignedTo;
  if (query.from || query.to) {
    filter.scheduledDate = {
      ...(query.from ? { $gte: query.from } : {}),
      ...(query.to ? { $lt: query.to } : {}),
    };
  }

  const skip = (query.page - 1) * query.limit;
  const [visits, total] = await Promise.all([
    SiteVisit.find(filter)
      .populate([...POPULATE])
      .sort({ scheduledDate: query.from ? 1 : -1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    SiteVisit.countDocuments(filter),
  ]);

  // A search over the lead's name can't be a mongo filter without a join, and the calendar
  // window already keeps the result set small, so it's applied here.
  const term = query.search?.trim().toLowerCase();
  const filtered = term
    ? visits.filter((visit) => {
        const lead = visit.lead as unknown as { firstName?: string; lastName?: string; phone?: string } | null;
        const name = `${lead?.firstName ?? ""} ${lead?.lastName ?? ""}`.toLowerCase();
        return name.includes(term) || (lead?.phone ?? "").includes(term);
      })
    : visits;

  return {
    visits: filtered,
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

export async function getSiteVisitById(orgId: string, id: string, permissionFilter: Record<string, unknown> = {}) {
  const visit = await SiteVisit.findOne({ _id: id, ...scoped(orgId), ...permissionFilter })
    .populate([...POPULATE])
    .populate("rescheduledTo", "scheduledDate status")
    .populate("rescheduledFrom", "scheduledDate status")
    .lean();
  if (!visit) {
    throw new ApiError(404, "Site visit not found");
  }
  return visit;
}

/** Mirrors the visit onto the lead's own timeline, which is where sales staff actually look. */
function logToLead(leadId: Types.ObjectId, title: string, description: string | undefined, performedBy: string) {
  return LeadActivity.create({ lead: leadId, type: "site_visit", title, description, performedBy });
}

/**
 * Warns when the host is already booked in the same window. Deliberately a 409 rather than
 * a silent overlap: double-booking a sales person is the single most common scheduling
 * mistake, and it is only ever noticed when the customer is already standing there.
 */
async function assertHostFree(
  orgId: string,
  assignedTo: string,
  start: Date,
  durationMinutes: number,
  excludeId?: Types.ObjectId
) {
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const sameDay = await SiteVisit.find({
    ...scoped(orgId),
    assignedTo,
    status: { $in: OPEN_VISIT_STATUSES },
    scheduledDate: {
      $gte: new Date(start.getTime() - 8 * 60 * 60_000),
      $lte: new Date(end.getTime() + 8 * 60 * 60_000),
    },
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  })
    .select("scheduledDate durationMinutes")
    .lean();

  const clash = sameDay.find((other) => {
    const otherStart = other.scheduledDate.getTime();
    const otherEnd = otherStart + (other.durationMinutes ?? 60) * 60_000;
    return otherStart < end.getTime() && start.getTime() < otherEnd;
  });

  if (clash) {
    throw new ApiError(
      409,
      `That team member already has a visit at ${clash.scheduledDate.toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
      })}`
    );
  }
}

export async function createSiteVisit(
  orgId: string,
  createdBy: string,
  body: z.infer<typeof createSiteVisitSchema>
) {
  await assertRefsInOrg(orgId, body);
  await assertHostFree(orgId, body.assignedTo, body.scheduledDate, body.durationMinutes ?? 60);

  const visit = await SiteVisit.create({ ...body, organization: orgId, createdBy });

  await logToLead(
    visit.lead,
    `Site visit scheduled for ${body.scheduledDate.toLocaleString("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
    })}`,
    body.meetingPoint ? `Meeting at ${body.meetingPoint}` : undefined,
    createdBy
  );

  return getSiteVisitById(orgId, visit._id.toString());
}

export async function updateSiteVisit(
  orgId: string,
  id: string,
  body: z.infer<typeof updateSiteVisitSchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  const visit = await findVisit(orgId, id, permissionFilter);
  if (!OPEN_VISIT_STATUSES.includes(visit.status as VisitStatus)) {
    throw new ApiError(409, `A ${visit.status.replace("_", " ")} visit can no longer be edited`);
  }

  await assertRefsInOrg(orgId, {
    project: body.project || null,
    assignedTo: body.assignedTo || null,
    properties: body.properties,
  });

  const assignedTo = body.assignedTo || visit.assignedTo.toString();
  const scheduledDate = body.scheduledDate ?? visit.scheduledDate;
  const duration = body.durationMinutes ?? visit.durationMinutes ?? 60;
  if (body.scheduledDate || body.assignedTo) {
    await assertHostFree(orgId, assignedTo, scheduledDate, duration, visit._id);
  }

  const { project, assignedTo: newAssignee, ...rest } = body;
  if (project !== undefined && project) visit.project = new Types.ObjectId(project);
  if (newAssignee !== undefined && newAssignee) visit.assignedTo = new Types.ObjectId(newAssignee);
  Object.assign(visit, rest);
  await visit.save();

  return getSiteVisitById(orgId, id);
}

/**
 * The only path a visit's status changes through. The legal moves come from
 * `VISIT_TRANSITIONS`, so "completed" can never be walked back into "scheduled" and the UI
 * can offer exactly what the API accepts.
 */
export async function transition(
  orgId: string,
  performedBy: string,
  id: string,
  body: z.infer<typeof transitionSchema>,
  permissionFilter: Record<string, unknown> = {}
) {
  const visit = await findVisit(orgId, id, permissionFilter);
  const from = visit.status as VisitStatus;
  const allowed = VISIT_TRANSITIONS[from] ?? [];

  if (!allowed.includes(body.status)) {
    throw new ApiError(
      409,
      allowed.length === 0
        ? `This visit is ${from.replace("_", " ")} and cannot be changed further`
        : `A ${from.replace("_", " ")} visit can only move to: ${allowed.join(", ").replace(/_/g, " ")}`
    );
  }

  switch (body.status) {
    case "confirmed": {
      visit.status = "confirmed";
      visit.confirmedAt = new Date();
      await visit.save();
      await logToLead(visit.lead, "Site visit confirmed", body.note, performedBy);
      break;
    }

    case "completed": {
      visit.status = "completed";
      visit.actualDate = body.actualDate ?? new Date();
      visit.completedAt = new Date();
      visit.interestLevel = body.interestLevel;
      if (body.rating !== undefined) visit.rating = body.rating;
      if (body.feedback !== undefined) visit.feedback = body.feedback;
      if (body.customerRemarks !== undefined) visit.customerRemarks = body.customerRemarks;
      await visit.save();

      await logToLead(
        visit.lead,
        `Site visit completed — ${body.interestLevel.replace("_", " ")}`,
        body.feedback,
        performedBy
      );
      // A visit is contact, so the lead's follow-up state has to reflect it.
      await Lead.updateOne({ _id: visit.lead }, { $set: { lastContactedAt: visit.actualDate } });
      break;
    }

    case "cancelled":
    case "no_show": {
      visit.status = body.status;
      visit.cancelledAt = new Date();
      visit.cancelReason = body.reason;
      await visit.save();
      await logToLead(
        visit.lead,
        body.status === "cancelled" ? "Site visit cancelled" : "Customer did not turn up",
        body.reason,
        performedBy
      );
      break;
    }

    case "rescheduled": {
      const assignedTo = body.assignedTo || visit.assignedTo.toString();
      await assertRefsInOrg(orgId, { assignedTo });
      await assertHostFree(orgId, assignedTo, body.scheduledDate, visit.durationMinutes ?? 60, visit._id);

      // The replacement is a new record rather than an edit, so the original slot and the
      // reason it moved both survive on the calendar.
      const replacement = await SiteVisit.create({
        organization: orgId,
        lead: visit.lead,
        project: visit.project,
        properties: visit.properties,
        assignedTo,
        scheduledDate: body.scheduledDate,
        durationMinutes: visit.durationMinutes,
        meetingPoint: visit.meetingPoint,
        address: visit.address,
        pickupRequired: visit.pickupRequired,
        pickupAddress: visit.pickupAddress,
        partySize: visit.partySize,
        notes: visit.notes,
        rescheduledFrom: visit._id,
        createdBy: performedBy,
      });

      visit.status = "rescheduled";
      visit.cancelReason = body.reason;
      visit.rescheduledTo = replacement._id;
      await visit.save();

      await logToLead(
        visit.lead,
        `Site visit moved to ${body.scheduledDate.toLocaleString("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
        })}`,
        body.reason,
        performedBy
      );

      return getSiteVisitById(orgId, replacement._id.toString());
    }
  }

  return getSiteVisitById(orgId, id);
}

/**
 * Closes off whatever visit a lead currently has open, used when the lead's own pipeline
 * moves into a stage the organization marked as `completesVisit`.
 *
 * Picks the most recent open booking, because a lead with two of them has had the earlier
 * one superseded. Returns null when there is nothing booked — a walk-in nobody scheduled is
 * a normal thing, not a reason to refuse the stage move.
 *
 * Deliberately not routed through `transition`: that path demands an interest level, which
 * belongs to the visit dialog. Here the lead's own remark is the record of what happened.
 */
export async function completeVisitForLead(
  orgId: string,
  performedBy: string,
  leadId: string,
  remark?: string
) {
  const visit = await SiteVisit.findOne({
    ...scoped(orgId),
    lead: new Types.ObjectId(leadId),
    status: { $in: OPEN_VISIT_STATUSES },
  }).sort({ scheduledDate: -1 });

  if (!visit) return null;

  visit.status = "completed";
  visit.actualDate = visit.actualDate ?? new Date();
  visit.completedAt = new Date();
  // Only as a fallback: a feedback note written in the visit dialog is the better record
  // and must not be overwritten by a passing stage remark.
  if (remark && !visit.feedback) visit.feedback = remark;
  await visit.save();

  await logToLead(visit.lead, "Site visit completed", remark, performedBy);
  return getSiteVisitById(orgId, visit._id.toString());
}

/* ------------------------------------------------------------------ photos */

/**
 * Attaches photos to a visit.
 *
 * Deliberately not restricted to visits that are already completed. The photos are picked in
 * the same dialog that marks the visit done, and they are uploaded before the status moves —
 * so that a failed upload leaves an open visit the user can simply retry, rather than a
 * completed one that silently lost its evidence.
 */
export async function addPhotos(
  orgId: string,
  id: string,
  files: Express.Multer.File[],
  permissionFilter: Record<string, unknown> = {}
) {
  if (files.length === 0) {
    throw new ApiError(400, "No photos were uploaded");
  }
  const visit = await findVisit(orgId, id, permissionFilter);
  const existing = visit.photos ?? [];

  if (existing.length + files.length > MAX_VISIT_PHOTOS) {
    // Multer has already written these to disk, so a rejection here has to clean up after
    // itself — otherwise every refused upload leaves orphaned files nothing references.
    // Awaited, so the disk is settled before the error goes out and an immediate retry is
    // not racing a pending unlink.
    await Promise.all(files.map((file) => removeUpload(publicUrl("media", file.filename))));
    throw new ApiError(
      400,
      existing.length >= MAX_VISIT_PHOTOS
        ? `This visit already has the maximum of ${MAX_VISIT_PHOTOS} photos`
        : `A visit can hold ${MAX_VISIT_PHOTOS} photos and this one already has ${existing.length}`
    );
  }

  visit.photos = [...existing, ...files.map((file) => publicUrl("media", file.filename))];
  await visit.save();
  return getSiteVisitById(orgId, id, permissionFilter);
}

/** Removes one photo, and the file behind it — nothing else references it. */
export async function removePhoto(
  orgId: string,
  id: string,
  url: string,
  permissionFilter: Record<string, unknown> = {}
) {
  const visit = await findVisit(orgId, id, permissionFilter);
  if (!(visit.photos ?? []).includes(url)) {
    throw new ApiError(404, "That photo is not on this visit");
  }
  visit.photos = (visit.photos ?? []).filter((photo) => photo !== url);
  await visit.save();
  removeUpload(url);
  return getSiteVisitById(orgId, id, permissionFilter);
}

/**
 * Counts for the calendar header and the working list. Scoped the same way the list is, so
 * a sales exec sees their own numbers rather than the whole team's.
 */
export async function visitSummary(orgId: string, permissionFilter: Record<string, unknown> = {}) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfToday = new Date(startOfToday.getTime() + 86_400_000);
  const endOfWeek = new Date(startOfToday.getTime() + 7 * 86_400_000);
  const base = { ...scoped(orgId), ...permissionFilter };
  const open = { status: { $in: OPEN_VISIT_STATUSES } };

  const [today, thisWeek, overdue, completedThisMonth] = await Promise.all([
    SiteVisit.countDocuments({ ...base, ...open, scheduledDate: { $gte: startOfToday, $lt: endOfToday } }),
    SiteVisit.countDocuments({ ...base, ...open, scheduledDate: { $gte: startOfToday, $lt: endOfWeek } }),
    // Still open but the slot has passed — somebody needs to close these off.
    SiteVisit.countDocuments({ ...base, ...open, scheduledDate: { $lt: now } }),
    SiteVisit.countDocuments({
      ...base,
      status: "completed",
      completedAt: { $gte: new Date(now.getFullYear(), now.getMonth(), 1) },
    }),
  ]);

  return { today, thisWeek, overdue, completedThisMonth };
}
