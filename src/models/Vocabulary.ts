import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * Pick-lists an organization can word for itself.
 *
 * These were all fixed mongoose enums. They share one model rather than getting a table
 * each because they're structurally identical — a key, a label, a colour and an order —
 * and one module means one management UI instead of four near-copies.
 *
 * Lead *statuses* deliberately stay in their own `LeadStatus` model: they carry real
 * semantics (won/lost stage, mandatory remarks) that drive aggregation, not just display.
 */
export const VOCABULARY_KINDS = [
  "lead_source",
  "lead_priority",
  "lead_lost_reason",
  "property_status",
  "project_type",
  "project_status",
  "unit_feature",
] as const;

export type VocabularyKind = (typeof VOCABULARY_KINDS)[number];

const vocabularySchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    kind: { type: String, enum: VOCABULARY_KINDS, required: true },
    /** Stable identifier stored on the referencing document. Never reassigned on rename. */
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    color: { type: String, default: "#64748b" },
    order: { type: Number, default: 0 },
    /**
     * Seeded with the organization. Renameable and recolourable, but not deletable —
     * integrations write fixed source keys, and existing records reference them.
     */
    isSystem: { type: Boolean, default: false },
    /** Retired entries stay readable on historical records but leave the pickers. */
    isActive: { type: Boolean, default: true },
    /**
     * property_status only: moving a unit into this status must name the buyer. Which
     * statuses hold a buyer is a per-org call — some orgs capture at "Reserved", others
     * only once money has moved — so it is a flag on the entry, not a hardcoded key list.
     */
    requiresBuyer: { type: Boolean, default: false },
    /**
     * lead_lost_reason only: picking this one is not an answer on its own, so the person
     * closing the lead has to type what actually happened. "Other" is the obvious case —
     * a lost report where a third of the rows say "Other" tells nobody anything.
     */
    requiresNote: { type: Boolean, default: false },
    /**
     * lead_source only: a lead from this channel came through a person, so capturing the
     * lead means capturing who sent it. Brokers and referrals are the obvious cases — "we
     * got 40 from brokers" is not actionable, "18 of them from Rakesh Gupta" is.
     *
     * A flag rather than a hardcoded key list, like every other behaviour here: orgs add
     * their own channels (loan agents, society RMs, channel partners) and every one of them
     * is a person with a name and a number.
     */
    requiresContact: { type: Boolean, default: false },
  },
  { timestamps: true }
);

vocabularySchema.index({ organization: 1, kind: 1, key: 1 }, { unique: true });
vocabularySchema.index({ organization: 1, kind: 1, order: 1 });

export type VocabularyDocument = InferSchemaType<typeof vocabularySchema> & { _id: Types.ObjectId };

export const Vocabulary = model("Vocabulary", vocabularySchema);
