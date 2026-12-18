import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * Lifecycle of a visit. `rescheduled` is terminal and points at the replacement visit, so
 * the calendar shows one live entry per booking while the original stays readable.
 */
export const VISIT_STATUSES = [
  "scheduled",
  "confirmed",
  "completed",
  "cancelled",
  "no_show",
  "rescheduled",
] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

/** Statuses a visit can still be acted on from. Everything else is history. */
export const OPEN_VISIT_STATUSES: VisitStatus[] = ["scheduled", "confirmed"];

/**
 * Which moves are legal from each status. Kept as data rather than a chain of ifs so the
 * API and the UI can be driven from the same table and never disagree about what is
 * offered versus what is accepted.
 */
export const VISIT_TRANSITIONS: Record<VisitStatus, VisitStatus[]> = {
  scheduled: ["confirmed", "completed", "cancelled", "no_show", "rescheduled"],
  confirmed: ["completed", "cancelled", "no_show", "rescheduled"],
  completed: [],
  cancelled: [],
  // A no-show is usually followed by a fresh booking rather than a dead end.
  no_show: ["rescheduled"],
  rescheduled: [],
};

/** How keen the visitor was, captured on completion. Drives follow-up priority. */
export const INTEREST_LEVELS = ["hot", "warm", "cold", "not_interested"] as const;

const siteVisitSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    lead: { type: Schema.Types.ObjectId, ref: "Lead", required: true },
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    /** Specific units being shown. Optional — plenty of first visits are just the site. */
    properties: [{ type: Schema.Types.ObjectId, ref: "Property" }],
    assignedTo: { type: Schema.Types.ObjectId, ref: "User", required: true },

    /* ------------------------------------------------------------------ when */
    scheduledDate: { type: Date, required: true },
    /** Lets the calendar show a block rather than a point in time. */
    durationMinutes: { type: Number, default: 60, min: 15, max: 480 },
    /** When they actually turned up, which is rarely the slot that was booked. */
    actualDate: { type: Date },

    /* ----------------------------------------------------------------- where */
    /** "Site office, Gate 2" — the project address alone is not enough to meet someone. */
    meetingPoint: { type: String, trim: true },
    /** Overrides the project address when the meeting point is somewhere else entirely. */
    address: { type: String, trim: true },
    pickupRequired: { type: Boolean, default: false },
    pickupAddress: { type: String, trim: true },
    /** How many people are coming, so the site team can plan. */
    partySize: { type: Number, min: 1, max: 50, default: 1 },
    /** Brief for whoever is hosting, written before the visit. */
    notes: { type: String },

    /* ---------------------------------------------------------------- status */
    status: { type: String, enum: VISIT_STATUSES, default: "scheduled" },
    confirmedAt: { type: Date },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
    /** Required by the service when cancelling or marking a no-show. */
    cancelReason: { type: String },

    /* --------------------------------------------------------------- outcome */
    feedback: { type: String },
    rating: { type: Number, min: 1, max: 5 },
    customerRemarks: { type: String },
    interestLevel: { type: String, enum: INTEREST_LEVELS },
    photos: [{ type: String }],

    /** Both sides of a reschedule, so the chain is walkable in either direction. */
    rescheduledTo: { type: Schema.Types.ObjectId, ref: "SiteVisit", default: null },
    rescheduledFrom: { type: Schema.Types.ObjectId, ref: "SiteVisit", default: null },

    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

siteVisitSchema.index({ organization: 1, scheduledDate: -1 });
siteVisitSchema.index({ lead: 1 });
siteVisitSchema.index({ project: 1 });
siteVisitSchema.index({ assignedTo: 1, scheduledDate: 1 });
/** The calendar's main read: one month of one org, optionally narrowed by status. */
siteVisitSchema.index({ organization: 1, status: 1, scheduledDate: 1 });

export type SiteVisitDocument = InferSchemaType<typeof siteVisitSchema> & { _id: Types.ObjectId };

export const SiteVisit = model("SiteVisit", siteVisitSchema);
