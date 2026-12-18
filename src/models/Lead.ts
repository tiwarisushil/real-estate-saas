import { Schema, model, Types, InferSchemaType } from "mongoose";
import { FACINGS } from "./Property";

const leadSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    project: { type: Schema.Types.ObjectId, ref: "Project", default: null },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, trim: true },
    email: { type: String, lowercase: true, trim: true },
    phone: { type: String, required: true, trim: true },
    alternatePhone: { type: String },
    /**
     * A `Vocabulary` key of kind "lead_source" belonging to this lead's organization.
     * Not an enum: orgs add their own channels (hoardings, society events, loan agents),
     * so the allowed set is per-tenant data, validated in the service layer.
     */
    source: { type: String, required: true },
    /** Free text from integrations — the campaign or form a lead arrived through. */
    sourceDetail: { type: String },
    /**
     * The person who sent this lead, for sources the org has flagged as needing one: the
     * broker, or whoever made the referral. Separate from `sourceDetail`, which integrations
     * already use for campaign names — one field carrying both would mean neither could be
     * reported on.
     */
    referrer: {
      name: { type: String, trim: true },
      phone: { type: String, trim: true },
    },
    /**
     * A `LeadStatus.key` belonging to this lead's organization. Deliberately not an enum:
     * each org defines its own pipeline, so the allowed set is per-tenant data and is
     * validated in the service layer against that org's configured statuses.
     */
    status: { type: String, default: "new" },
    /** A `Vocabulary` key of kind "lead_priority". Per-org, same reasoning as `source`. */
    priority: { type: String, default: "medium" },
    budget: {
      min: { type: Number },
      max: { type: Number },
    },
    /*
     * Replaces a `propertyPreference` sub-document that was declared here and never written
     * to by any code path — no validation, no form, no service touched it. These three are
     * the questions a rep actually asks on the call-back, so they are the ones that exist.
     */
    /**
     * What kind of property they want, as `Vocabulary` keys of kind "project_type" — the very
     * same list projects are tagged with, so "who is looking for what we have" is a direct
     * match rather than two vocabularies that drift apart.
     *
     * Plural: somebody weighing a shop against a flat is one buyer, not two leads.
     */
    interestedTypes: [{ type: String }],
    /** Where the client lives. Free text — an Indian address does not fit fixed fields. */
    address: { type: String, trim: true },
    /**
     * Areas they would buy in.
     *
     * Free text rather than a vocabulary: locality names are endless and hyper-local, and a
     * rep on a call needs to be able to type "near Sarjapur signal" without an admin having
     * to add it to a list first.
     */
    interestedLocations: [{ type: String, trim: true }],
    /**
     * How many bedrooms. Plural: weighing a 2 BHK against a 3 BHK is one buyer deciding, and
     * forcing a single answer on the call means the wider half of their range is never
     * recorded — so they never surface against stock they would happily have bought.
     */
    bhk: [{ type: Number }],
    /**
     * Which way they want it to face, from the same list a unit's own `facing` uses. Vastu
     * makes this a real filter here rather than a nicety.
     */
    facing: [{ type: String, enum: FACINGS }],
    /**
     * Carpet area they are after, in square feet. A range for the same reason budget is one —
     * nobody answers "how big?" with a single number.
     */
    areaRange: {
      min: { type: Number },
      max: { type: Number },
    },
    interestedProperties: [{ type: Schema.Types.ObjectId, ref: "Property" }],
    assignedTo: { type: Schema.Types.ObjectId, ref: "User", default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    notes: { type: String },
    /**
     * Why the lead was lost, as a `Vocabulary` key of kind "lead_lost_reason". The report
     * groups on this; `lostReason` below stays as the free-text detail, which is what the
     * field always held and is still where "Other" gets explained.
     */
    lostReasonKey: { type: String, default: null },
    lostReason: { type: String },
    nextFollowUp: { type: Date },
    lastContactedAt: { type: Date },
    /**
     * When the stage last moved. Defaulted to creation time rather than left empty: a lead
     * nobody has touched has been sitting in its opening stage since it arrived, which is
     * the honest answer to "how long has this been here" and the one the column has to show.
     *
     * A priority change on its own does not count. The question this answers is how long the
     * lead has been stuck where it is, and re-flagging a lead as cold does not move it.
     */
    statusChangedAt: { type: Date, default: Date.now },
    score: { type: Number, default: 0, min: 0, max: 100 },
    tags: [{ type: String }],
    customFields: { type: Schema.Types.Mixed, default: {} },
    convertedToCustomer: { type: Schema.Types.ObjectId, ref: "Customer", default: null },
    /** Soft delete. See the read hooks below — deleted leads leave every query by default. */
    isActive: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    deleteReason: { type: String },
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

leadSchema.virtual("activities", {
  ref: "LeadActivity",
  localField: "_id",
  foreignField: "lead",
  options: { sort: { createdAt: -1 } },
});

leadSchema.virtual("siteVisits", {
  ref: "SiteVisit",
  localField: "_id",
  foreignField: "lead",
  options: { sort: { scheduledDate: -1 } },
});

/**
 * Deleted leads are filtered out at the schema level rather than at each of the ~35 query
 * sites across dashboards, reports, exports and pipelines. Forgetting one would silently
 * put deleted leads back into a count, so the invariant lives where it cannot be skipped.
 *
 * `$ne: false` rather than `true`: leads created before this field existed have no
 * `isActive` at all and must still count as live, with no backfill needed.
 *
 * Only *reads* are hooked. Writes deliberately still reach deleted leads — retiring a
 * pipeline stage has to migrate them too, or restoring one would point at a status that
 * no longer resolves.
 */
const LIVE_ONLY = { isActive: { $ne: false } };

leadSchema.pre(/^find|^count|^distinct/, function (this: { getOptions: () => Record<string, unknown>; where: (o: object) => unknown }) {
  if (this.getOptions().withDeleted) return;
  this.where(LIVE_ONLY);
});

leadSchema.pre("aggregate", function () {
  if ((this.options as { withDeleted?: boolean } | undefined)?.withDeleted) return;
  this.pipeline().unshift({ $match: LIVE_ONLY });
});

leadSchema.index({ organization: 1, status: 1 });
leadSchema.index({ organization: 1, assignedTo: 1 });
leadSchema.index({ project: 1 });
leadSchema.index({ organization: 1, phone: 1 }); // duplicate detection
leadSchema.index({ organization: 1, email: 1 });
leadSchema.index({ organization: 1, createdAt: -1 });
leadSchema.index({ organization: 1, statusChangedAt: -1 });
leadSchema.index({ organization: 1, isActive: 1 });

export type LeadDocument = InferSchemaType<typeof leadSchema> & { _id: Types.ObjectId };

export const Lead = model("Lead", leadSchema);
