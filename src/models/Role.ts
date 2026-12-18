import { Schema, model, Types, InferSchemaType } from "mongoose";

const roleSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", default: null }, // null = system-level role
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, lowercase: true, trim: true },
    description: { type: String },
    isSystem: { type: Boolean, default: false }, // system roles can't be deleted/renamed
    isActive: { type: Boolean, default: true },
    permissions: [
      {
        _id: false,
        permission: { type: Schema.Types.ObjectId, ref: "Permission", required: true },
        conditions: { type: Schema.Types.Mixed, default: null }, // e.g. { ownOnly: true }
      },
    ],
  },
  { timestamps: true }
);

roleSchema.index({ organization: 1, slug: 1 }, { unique: true });
roleSchema.index({ isSystem: 1 });

export type RoleDocument = InferSchemaType<typeof roleSchema> & { _id: Types.ObjectId };

export const Role = model("Role", roleSchema);
