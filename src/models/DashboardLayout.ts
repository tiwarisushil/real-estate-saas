import { Schema, model, Types, InferSchemaType } from "mongoose";

export const WIDGET_SIZES = ["sm", "md", "lg", "full"] as const;

/**
 * One organization's home screen, as data rather than code.
 *
 * A row with `role: null` is the organization default. A row carrying a role overrides it
 * for that role only — so an org admin's home can show revenue while a telecaller's shows
 * today's follow-ups, without either being hardcoded.
 *
 * `widgets[].id` deliberately references the frontend widget registry and is not validated
 * here: the catalogue of what can be rendered belongs in one place, and an id the client no
 * longer recognises is simply skipped rather than breaking the whole layout.
 */
const dashboardLayoutSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    role: { type: Schema.Types.ObjectId, ref: "Role", default: null },
    widgets: [
      {
        _id: false,
        id: { type: String, required: true },
        size: { type: String, enum: WIDGET_SIZES, default: "md" },
      },
    ],
    updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

dashboardLayoutSchema.index({ organization: 1, role: 1 }, { unique: true });

export type DashboardLayoutDocument = InferSchemaType<typeof dashboardLayoutSchema> & { _id: Types.ObjectId };

export const DashboardLayout = model("DashboardLayout", dashboardLayoutSchema);
