import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * Semantic bucket a status belongs to. Renaming "Booking" to "Deal Closed" must not break
 * conversion maths, so every aggregation keys off `stage` rather than a hardcoded label.
 */
export const STATUS_STAGES = ["open", "won", "lost"] as const;
export type StatusStage = (typeof STATUS_STAGES)[number];

/**
 * A pipeline stage as one organization names it. `key` is the stable identifier written to
 * `Lead.status`; `label` is what the org calls it and may be edited freely.
 */
const leadStatusSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    color: { type: String, default: "#2563eb" },
    /** Position on the kanban board and in every status dropdown. */
    order: { type: Number, default: 0 },
    stage: { type: String, enum: STATUS_STAGES, default: "open" },
    /** The status a newly created lead lands on. Exactly one per org. */
    isDefault: { type: Boolean, default: false },
    /**
     * Seeded with the org. Renameable and recolourable, but not deletable — dropping one
     * would orphan leads created before the org customised its pipeline.
     */
    isSystem: { type: Boolean, default: false },
    /** Retired statuses stay readable on historical leads but leave the dropdowns. */
    isActive: { type: Boolean, default: true },
    /** Forces a remark on entry even when the org has made remarks optional overall. */
    requiresRemark: { type: Boolean, default: false },
    /**
     * This stage means "a site visit is booked", so entering it books one.
     *
     * Per-organization rather than a hardcoded `key === "site_visit_scheduled"` check: every
     * org renames and reshapes its own pipeline, and some run two visit stages (a first
     * viewing and a re-visit) while others run none. The behaviour has to follow whatever
     * they call it.
     */
    schedulesVisit: { type: Boolean, default: false },
    /**
     * This stage means "the visit happened", so entering it closes the open one off.
     *
     * The counterpart of `schedulesVisit`, and per-organization for the same reason. Without
     * it a lead could say the visit was done while the visit itself sat on the calendar as
     * still scheduled — two records disagreeing about the same afternoon.
     */
    completesVisit: { type: Boolean, default: false },
    /**
     * This stage means "they bought", so entering it offers to turn the lead into a buyer.
     *
     * Same reasoning as the two visit flags: which stage means "sold" is the organization's
     * own decision — some book at token, some only at agreement — so the behaviour follows
     * the stage they flag rather than a hardcoded key.
     *
     * Offered, not forced. A unit is sometimes booked by a walk-in who was never a lead, and
     * the conversion can be done later from the lead itself, so the stage move is never
     * blocked by it the way `schedulesVisit` blocks on a missing visit.
     */
    convertsToBuyer: { type: Boolean, default: false },
  },
  { timestamps: true }
);

leadStatusSchema.index({ organization: 1, key: 1 }, { unique: true });
leadStatusSchema.index({ organization: 1, order: 1 });

export type LeadStatusDocument = InferSchemaType<typeof leadStatusSchema> & { _id: Types.ObjectId };

export const LeadStatus = model("LeadStatus", leadStatusSchema);
