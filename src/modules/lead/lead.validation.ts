import { z } from "zod";
import { objectId, optionalId, optionalNumber, optionalText } from "../../utils/validators";
import { FACINGS } from "../../models/Property";

/**
 * Statuses, sources and priorities are all per-organization now (`LeadStatus` and
 * `Vocabulary`), so none of them can be a zod enum here — the shape is just "a key", and
 * the service checks each against the org's own configuration.
 */
const statusKey = z.string().trim().min(1).max(60);
const vocabKey = z.string().trim().min(1).max(60);

export const createLeadSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().max(60).optional(),
  email: z.string().trim().email().optional().or(z.literal("")),
  phone: z.string().trim().min(6).max(20),
  alternatePhone: z.string().trim().max(20).optional(),
  source: vocabKey,
  sourceDetail: z.string().trim().max(120).optional(),
  /**
   * Who sent this lead. Required by the service when the chosen source is one the
   * organization has flagged as arriving through a person — a broker or a referral.
   */
  referrer: z
    .object({
      name: z.string().trim().max(80).optional().or(z.literal("")),
      phone: z
        .string()
        .trim()
        .regex(/^[0-9+\-\s()]{7,20}$/, "Enter a valid phone number")
        .optional()
        .or(z.literal("")),
    })
    .optional(),
  status: statusKey.optional(),
  priority: vocabKey.optional(),
  project: optionalId,
  budget: z.object({ min: z.number().nonnegative().optional(), max: z.number().nonnegative().optional() }).optional(),
  assignedTo: optionalId,
  notes: z.string().trim().max(4000).optional(),
  nextFollowUp: z.coerce.date().optional().nullable(),
  tags: z.array(z.string().trim().max(40)).optional(),
  /**
   * What they are shopping for. `project_type` vocabulary keys, checked in the service the
   * same way `source` and `priority` are — capped so the picker stays a choice rather than a
   * tick-list of the whole catalogue.
   */
  interestedTypes: z.array(vocabKey).max(8).optional(),
  /** Where the client lives. Nullable so an emptied field clears rather than being rejected. */
  address: optionalText(400),
  /** Areas they would buy in — free text, so a rep can type whatever the caller says. */
  interestedLocations: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  /** Bedroom counts they would consider. 0 covers a studio or a plot. */
  bhk: z.array(z.number().int().min(0).max(20)).max(6).optional(),
  /** Acceptable facings, drawn from the same list a unit's own facing uses. */
  facing: z.array(z.enum(FACINGS)).max(8).optional(),
  /** Carpet area in square feet. Nullable inside, so a cleared box means "no limit". */
  areaRange: z
    .object({ min: optionalNumber({ min: 0 }), max: optionalNumber({ min: 0 }) })
    .nullish()
    .transform((v) => v ?? undefined),
  /** Values for the org-defined fields; checked against their definitions in the service. */
  customFields: z.record(z.string(), z.unknown()).optional(),
});

/**
 * `status` and `assignedTo` are omitted deliberately: stage moves go through
 * PATCH /leads/:id/status and ownership through PATCH /leads/:id/assign, both of which
 * demand a reason. Letting a general edit slip either through would be the one path that
 * loses why it happened — and, for ownership, the only one that skips the ledger.
 */
export const updateLeadSchema = createLeadSchema.partial().omit({ status: true, assignedTo: true }).extend({
  lostReason: z.string().trim().max(300).optional(),
  score: z.number().int().min(0).max(100).optional(),
});

/**
 * The booking made when a lead enters a stage the org has marked as `schedulesVisit`.
 * Required for those stages and ignored for every other, so the shape stays one schema.
 */
const visitBookingSchema = z.object({
  project: objectId,
  assignedTo: objectId,
  scheduledDate: z.coerce.date(),
  durationMinutes: z.number().int().min(15).max(480).optional(),
  partySize: z.number().int().min(1).max(50).optional(),
  meetingPoint: z.string().trim().max(160).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const changeStatusSchema = z.object({
  status: statusKey,
  /**
   * Changed alongside the stage, or on its own with the stage left where it is.
   *
   * A call where the buyer goes cold is one conversation, not two edits: the person on the
   * phone should be able to drop the priority and say why in the same breath, rather than
   * changing the stage here and the priority somewhere else with no reason attached.
   */
  priority: vocabKey.optional(),
  /** Why the lead moved. Required — the audit trail is the point of the endpoint. */
  remark: z.string().trim().min(1, "A remark is required when changing status").max(1000),
  /** A `lead_lost_reason` key. Required by the service when the target stage is a lost one. */
  lostReasonKey: vocabKey.optional(),
  /** Free text alongside it — mandatory when the chosen reason is one that demands detail. */
  lostReason: z.string().trim().max(300).optional(),
  /**
   * Only read when the target stage books a visit. Moving a lead to "Site visit scheduled"
   * and recording nothing but a remark leaves the calendar empty and the visit existing
   * only as a sentence somebody typed.
   */
  visit: visitBookingSchema.optional(),
  /**
   * Only read when the target stage converts to a buyer, and optional even then — a unit is
   * sometimes booked by a walk-in who was never a lead, so the move is never blocked on it.
   *
   * Omitted means "skip, this is not a buyer yet". `{}` creates one from the lead's own
   * details; `{ link }` joins an existing buyer, which is the repeat-purchaser case.
   */
  buyer: z.object({ link: optionalId }).optional(),
  /**
   * What the caller said they want, captured on the call that moved the stage.
   *
   * Rides along with the move rather than going through a second request: the two happen in
   * one dialog, and splitting them would let the stage change succeed while the requirement
   * quietly failed.
   */
  requirement: z
    .object({
      interestedTypes: z.array(vocabKey).max(8).optional(),
      bhk: z.array(z.number().int().min(0).max(20)).max(6).optional(),
      interestedLocations: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    })
    .optional(),
});

/** The same choice, offered on its own from the lead when the stage move was skipped. */
export const convertLeadSchema = z.object({ link: optionalId });

/**
 * `reason` is optional here and made mandatory by the service *only when the lead already
 * has an owner*. Giving an unowned lead its first owner is routine and shouldn't demand a
 * justification; taking one off a colleague is the thing that later gets argued about.
 */
export const assignLeadSchema = z.object({
  assignedTo: objectId.nullable(),
  reason: z.string().trim().max(500).optional(),
  note: z.string().trim().max(1000).optional(),
});

/** Ids a bulk action applies to. Capped so one request cannot rewrite a whole database. */
const idList = z.array(objectId).min(1, "Select at least one lead").max(500, "Select at most 500 leads at once");

/**
 * One request per bulk action rather than a generic patch: each action needs different
 * fields, different permissions and a different timeline entry, and a discriminated union
 * makes all three impossible to mix up.
 */
export const bulkActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("assign"),
    ids: idList,
    /** Not nullable — clearing an owner is its own action, so neither can happen by accident. */
    assignedTo: objectId,
    /** Required by the service if any selected lead already has an owner. */
    reason: z.string().trim().max(500).optional(),
    note: z.string().trim().max(1000).optional(),
  }),
  z.object({
    action: z.literal("unassign"),
    ids: idList,
    /** Always taking leads away from someone, so this is never optional. */
    reason: z.string().trim().min(1, "Give a reason for unassigning these leads").max(500),
  }),
  z.object({
    action: z.literal("status"),
    ids: idList,
    status: statusKey,
    /** Same rule as a single move — the audit trail is the point. */
    remark: z.string().trim().min(1, "A remark is required when changing status").max(1000),
    /** Required when the target stage is a lost one; one reason covers the whole selection. */
    lostReasonKey: vocabKey.optional(),
    lostReason: z.string().trim().max(300).optional(),
  }),
  z.object({ action: z.literal("priority"), ids: idList, priority: vocabKey }),
  z.object({ action: z.literal("source"), ids: idList, source: vocabKey }),
  z.object({ action: z.literal("project"), ids: idList, project: objectId.nullable() }),
  z.object({
    action: z.literal("delete"),
    ids: idList,
    reason: z.string().trim().min(1, "Give a reason for removing these leads").max(500),
  }),
]);

/** Deleting a lead hides a person's whole history, so it has to say why. */
export const softDeleteSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason for removing this lead").max(500),
});

export const listLeadsQuerySchema = z.object({
  search: z.string().optional(),
  status: statusKey.optional(),
  priority: vocabKey.optional(),
  source: vocabKey.optional(),
  project: objectId.optional(),
  assignedTo: objectId.optional(),
  /** Created between these two. Both ends inclusive, so send an end-of-day for `endDate`. */
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  /**
   * The same window against the last stage move rather than creation. A separate pair, not a
   * mode switch on the one above, so "created in June and moved last week" stays askable —
   * the reports will want it even though the table filters on one at a time.
   */
  statusChangedStart: z.coerce.date().optional(),
  statusChangedEnd: z.coerce.date().optional(),
  /** Show *only* soft-deleted leads — the recycle bin view. */
  deletedOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  sort: z.string().optional(),
});

/**
 * Export reuses the list filters so what downloads is exactly what the table is showing,
 * minus paging — the whole filtered set, not the page in front of you.
 */
export const exportLeadsQuerySchema = listLeadsQuerySchema
  .omit({ page: true, limit: true })
  .extend({ ids: z.string().optional() });

export const createActivitySchema = z.object({
  type: z.enum(["call", "email", "whatsapp", "meeting", "note", "follow_up"]),
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional(),
  callDuration: z.number().int().min(0).optional(),
  callType: z.enum(["incoming", "outgoing", "missed"]).optional(),
  nextFollowUp: z.coerce.date().optional().nullable(),
});

/**
 * Import options. They ride alongside a multipart file, so everything arrives as a string
 * and is coerced here rather than being trusted.
 */
export const importOptionsSchema = z.object({
  /** Column index -> lead field, or null to ignore that column. */
  mapping: z.record(z.string(), z.string().nullable()),
  defaults: z
    .object({
      source: vocabKey,
      status: statusKey.optional(),
      priority: vocabKey.optional(),
      project: optionalId,
      assignedTo: optionalId,
    })
    .strict(),
  skipDuplicates: z.boolean().default(true),
  /** True checks the file and reports what would happen without writing anything. */
  dryRun: z.boolean().default(false),
});
