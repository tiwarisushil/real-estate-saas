import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * Audit trail for a unit. Every status move carries a mandatory note, so "why is A-501 still
 * blocked?" is answerable months later without asking around.
 */
const propertyActivitySchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    property: { type: Schema.Types.ObjectId, ref: "Property", required: true },
    type: {
      type: String,
      enum: ["status_change", "buyer_assigned", "buyer_cleared", "note", "created", "deleted", "restored"],
      required: true,
    },
    title: { type: String, required: true },
    /** The note the user typed. Required by the service on status changes and deletions. */
    note: { type: String },
    metadata: {
      oldStatus: { type: String },
      newStatus: { type: String },
      buyer: { type: Schema.Types.ObjectId, ref: "Customer" },
      bookingAmount: { type: Number },
    },
    performedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

propertyActivitySchema.index({ property: 1, createdAt: -1 });
propertyActivitySchema.index({ organization: 1, createdAt: -1 });

export type PropertyActivityDocument = InferSchemaType<typeof propertyActivitySchema> & { _id: Types.ObjectId };

export const PropertyActivity = model("PropertyActivity", propertyActivitySchema);
