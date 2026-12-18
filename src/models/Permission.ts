import { Schema, model, Types, InferSchemaType } from "mongoose";

const permissionSchema = new Schema(
  {
    module: { type: String, required: true },
    action: { type: String, required: true },
    description: { type: String },
  },
  { timestamps: true }
);

permissionSchema.index({ module: 1, action: 1 }, { unique: true });

export type PermissionDocument = InferSchemaType<typeof permissionSchema> & { _id: Types.ObjectId };

export const Permission = model("Permission", permissionSchema);
