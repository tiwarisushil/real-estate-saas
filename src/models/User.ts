import { Schema, model, Types, InferSchemaType } from "mongoose";

const userSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", default: null }, // null for super admins
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, trim: true },
    phone: { type: String, trim: true },
    avatarUrl: { type: String },
    role: { type: Schema.Types.ObjectId, ref: "Role", required: true },
    isSuperAdmin: { type: Boolean, default: false },
    status: { type: String, enum: ["active", "invited", "disabled"], default: "active" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    lastLoginAt: { type: Date },

    /**
     * When the password last changed. A session refresh made with a token issued before
     * this moment is refused, so resetting somebody's password ends the sessions it was
     * protecting instead of leaving them running.
     */
    passwordChangedAt: { type: Date, default: null },
    /**
     * Set when an admin hands out a password on the person's behalf. The app nags them to
     * replace it with one only they know.
     */
    mustChangePassword: { type: Boolean, default: false },
  },
  { timestamps: true }
);

userSchema.index({ organization: 1 });
userSchema.index({ organization: 1, status: 1 });

export type UserDocument = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };

export const User = model("User", userSchema);
