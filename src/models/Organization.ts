import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * What a tenant is allowed to do right now. Deliberately separate from `subscriptionStatus`,
 * which records what billing thinks: an org can be `past_due` on paper while the platform
 * still lets them work, and the day that stops being true is a decision somebody makes here.
 *
 * - `active`    — normal.
 * - `suspended` — read-only grace. They can log in and see everything, but cannot change
 *                 anything. This is the lever for an overdue invoice: a builder mid-deal
 *                 doesn't lose sight of their pipeline, but the pressure is unmistakable.
 * - `blocked`   — hard lockout. Login is refused and live sessions stop at the next request.
 */
export const ORG_ACCESS = ["active", "suspended", "blocked"] as const;
export type OrgAccess = (typeof ORG_ACCESS)[number];

export const SUBSCRIPTION_PLANS = ["free", "basic", "pro", "enterprise"] as const;
export type SubscriptionPlan = (typeof SUBSCRIPTION_PLANS)[number];

const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    email: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    address: { type: String },
    city: { type: String },
    state: { type: String },
    country: { type: String, default: "India" },
    logo: { type: String },
    website: { type: String },
    gstNumber: { type: String },
    reraNumber: { type: String },

    /* ------------------------------------------------------------ subscription */
    subscriptionPlan: { type: String, enum: SUBSCRIPTION_PLANS, default: "free" },
    subscriptionStatus: {
      type: String,
      enum: ["active", "inactive", "suspended", "expired"],
      default: "active",
    },
    /**
     * Reference only, for now. Plan and seat ceiling are recorded and shown on the platform
     * screens but nothing is gated on them — access is whatever a platform admin sets below.
     */
    maxUsers: { type: Number, default: 5 },

    /* ------------------------------------------------------------------ access */
    access: { type: String, enum: ORG_ACCESS, default: "active" },
    /** Shown to the tenant's staff, so being cut off is never unexplained. */
    accessReason: { type: String, trim: true },
    accessChangedAt: { type: Date, default: null },
    accessChangedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },

    /**
     * Mirror of `access !== "blocked"`, kept only because the platform list, filters and
     * stats query it. `access` is the source of truth; this is written alongside it in
     * `setAccess` and should never be set anywhere else.
     */
    isActive: { type: Boolean, default: true },

    settings: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

organizationSchema.index({ isActive: 1 });
organizationSchema.index({ access: 1 });

export type OrganizationDocument = InferSchemaType<typeof organizationSchema> & { _id: Types.ObjectId };

export interface EffectiveAccess {
  access: OrgAccess;
  /** Why, in words the tenant's own staff can read. */
  reason?: string;
}

/**
 * What an organization is allowed to do right now. A thin read today — access is only ever
 * what a platform admin set — but every caller goes through it so that adding a rule later
 * (a lapsed subscription, say) lands in one place rather than in each guard.
 */
export function effectiveAccess(org: {
  access?: OrgAccess | null;
  accessReason?: string | null;
}): EffectiveAccess {
  return {
    access: (org.access ?? "active") as OrgAccess,
    reason: org.accessReason ?? undefined,
  };
}

export const Organization = model("Organization", organizationSchema);
