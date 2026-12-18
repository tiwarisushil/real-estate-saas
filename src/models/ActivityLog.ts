import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * The account/security audit trail: who signed in, who was created, disabled, reassigned a
 * role, or changed an organization's settings — the questions an admin asks about *people*,
 * not about one lead or one unit. Those already have their own timelines (`LeadActivity`,
 * `PropertyActivity`); this is the layer above them, indexed by who did it rather than by
 * which record it touched.
 *
 * The model existed before anything wrote to it — defined, registered with Mongoose, even
 * granted a permission, but never actually used. This wires it up.
 */
const activityLogSchema = new Schema(
  {
    /** Null only for a platform-level action with no single organization — none exist yet. */
    organization: { type: Schema.Types.ObjectId, ref: "Organization" },
    performedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    module: { type: String, required: true },
    action: { type: String, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    entityType: { type: String, required: true },
    /** A short, human line — "Reassigned Priya Nair from Sales Executive to Sales Head". */
    summary: { type: String },
    oldData: { type: Schema.Types.Mixed },
    newData: { type: Schema.Types.Mixed },
    ipAddress: { type: String },
    userAgent: { type: String },
  },
  { timestamps: true }
);

activityLogSchema.index({ organization: 1, createdAt: -1 });
activityLogSchema.index({ organization: 1, performedBy: 1, createdAt: -1 });
activityLogSchema.index({ organization: 1, module: 1, createdAt: -1 });
activityLogSchema.index({ entityId: 1, entityType: 1 });
// Self-pruning, same reasoning as IntegrationEvent: this carries staff activity and IP
// addresses indefinitely otherwise, which is more retention than an audit trail needs.
activityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

export type ActivityLogDocument = InferSchemaType<typeof activityLogSchema> & { _id: Types.ObjectId };

export const ActivityLog = model("ActivityLog", activityLogSchema);
