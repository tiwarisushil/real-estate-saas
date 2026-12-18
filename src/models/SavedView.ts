import { Schema, model, Types, InferSchemaType } from "mongoose";

export const SAVED_VIEW_ENTITIES = ["lead"] as const;
export type SavedViewEntity = (typeof SAVED_VIEW_ENTITIES)[number];

/**
 * A named set of list filters. A telecaller re-applying "my leads, hot, follow-up overdue"
 * every morning saves it once instead.
 *
 * `filters` is stored opaquely: the list page owns which query params exist, and pinning
 * this schema to today's filter set would mean a migration every time one is added. Unknown
 * keys are simply ignored when the view is applied.
 */
const savedViewSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    /** Views are personal unless shared with the whole organization. */
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    entity: { type: String, enum: SAVED_VIEW_ENTITIES, required: true, default: "lead" },
    name: { type: String, required: true, trim: true },
    filters: { type: Schema.Types.Mixed, default: {} },
    /** Visible to everyone in the org, not just the owner. */
    isShared: { type: Boolean, default: false },
    /** The owner's landing view for this list. At most one per owner per entity. */
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true }
);

savedViewSchema.index({ organization: 1, entity: 1, owner: 1 });
savedViewSchema.index({ organization: 1, entity: 1, isShared: 1 });

export type SavedViewDocument = InferSchemaType<typeof savedViewSchema> & { _id: Types.ObjectId };

export const SavedView = model("SavedView", savedViewSchema);
