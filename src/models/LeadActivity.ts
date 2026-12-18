import { Schema, model, Types, InferSchemaType } from "mongoose";

const leadActivitySchema = new Schema(
  {
    lead: { type: Schema.Types.ObjectId, ref: "Lead", required: true },
    type: {
      type: String,
      enum: [
        "call",
        "email",
        "whatsapp",
        "meeting",
        "note",
        "status_change",
        "assignment_change",
        "site_visit",
        "follow_up",
      ],
      required: true,
    },
    title: { type: String, required: true },
    description: { type: String },
    metadata: {
      callDuration: { type: Number },
      callType: { type: String },
      emailSubject: { type: String },
      oldStatus: { type: String },
      newStatus: { type: String },
      oldPriority: { type: String },
      newPriority: { type: String },
      lostReasonKey: { type: String },
      /** The reason the user gave for moving the lead between stages. */
      remark: { type: String },
      oldAssignee: { type: Schema.Types.ObjectId, ref: "User" },
      newAssignee: { type: Schema.Types.ObjectId, ref: "User" },
    },
    performedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

leadActivitySchema.index({ lead: 1, createdAt: -1 });

export type LeadActivityDocument = InferSchemaType<typeof leadActivitySchema> & { _id: Types.ObjectId };

export const LeadActivity = model("LeadActivity", leadActivitySchema);
