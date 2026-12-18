import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * Why an ownership change happened. Kept separate from the reason text because reports
 * group on this — "how many leads did we reclaim for missed SLA last month" is a question
 * a builder asks, and it cannot be answered by reading free-text reasons.
 */
export const ASSIGNMENT_TYPES = [
  /** The lead's first owner, set when it was created or captured. */
  "initial",
  /** One lead moved by hand from the lead's own screen. */
  "manual",
  /** Part of a multi-lead action from the leads table. */
  "bulk",
  /** Everything a leaving or deactivated user owned, handed to someone else in one go. */
  "exit_transfer",
  /** A previous change of any kind, put back. */
  "undo",
] as const;
export type AssignmentType = (typeof ASSIGNMENT_TYPES)[number];

/**
 * One row per ownership span of one lead — an append-only ledger of who held it, from
 * when until when, and why it moved.
 *
 * `Lead.assignedTo` alone can only ever answer "who has it now". Commission disputes,
 * "who was working this when it went cold", and undoing a mistaken bulk reassign all need
 * the shape of the history, and `LeadActivity` cannot serve that: it is a human-readable
 * feed mixing calls, notes and status moves, with no notion of a span and nothing a report
 * can aggregate.
 */
const leadAssignmentSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    lead: { type: Schema.Types.ObjectId, ref: "Lead", required: true },

    /** Null when the lead had no owner before this — an assignment rather than a handover. */
    fromUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
    /** Null means the lead was deliberately put back in the unassigned pool. */
    toUser: { type: Schema.Types.ObjectId, ref: "User", default: null },

    type: { type: String, enum: ASSIGNMENT_TYPES, default: "manual" },
    /** Required by the service whenever a lead is taken off someone. */
    reason: { type: String, trim: true },

    /**
     * Groups every row written by one bulk action or one exit transfer, so the whole
     * operation can be shown as a unit and reversed as a unit.
     */
    batch: { type: Schema.Types.ObjectId, default: null },

    /** Site visits that moved with the lead, for the record of what else the handover touched. */
    visitsMoved: { type: Number, default: 0 },

    assignedAt: { type: Date, default: Date.now },
    /** Set when the next change supersedes this span. Null on the span that is current. */
    releasedAt: { type: Date, default: null },

    performedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Set on the rows of a batch that has been put back, so it cannot be undone twice. */
    revertedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

/** The lead's own history, newest first. */
leadAssignmentSchema.index({ lead: 1, assignedAt: -1 });
/** "What did this person hold, and when" — drives the workload count and exit transfers. */
leadAssignmentSchema.index({ organization: 1, toUser: 1, releasedAt: 1 });
/** Undo reads a whole batch at once. */
leadAssignmentSchema.index({ batch: 1 });

export type LeadAssignmentDocument = InferSchemaType<typeof leadAssignmentSchema> & { _id: Types.ObjectId };

export const LeadAssignment = model("LeadAssignment", leadAssignmentSchema);
