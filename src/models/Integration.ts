import { Schema, model, Types, InferSchemaType, HydratedDocument } from "mongoose";

export const INTEGRATION_PROVIDERS = [
  "meta",
  "google",
  "99acres",
  "magicbricks",
  "housing",
  "nobroker",
  "generic",
] as const;

export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

const integrationSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
    isActive: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["not_configured", "connected", "error"],
      default: "not_configured",
    },
    /** AES-256-GCM blob from utils/crypto — never selected into a client response. */
    credentials: { type: String, select: false },
    /** Non-secret provider settings: pageId, formIds, customerId, etc. */
    config: { type: Schema.Types.Mixed, default: {} },
    /** Source payload path -> lead field, e.g. { phone: "phone_number" }. */
    fieldMapping: { type: Schema.Types.Mixed, default: {} },
    defaults: {
      project: { type: Schema.Types.ObjectId, ref: "Project", default: null },
      assignedTo: { type: Schema.Types.ObjectId, ref: "User", default: null },
      priority: { type: String, enum: ["hot", "warm", "cold", "medium"], default: "medium" },
    },
    /** Identifies the organization on unauthenticated inbound webhook calls. */
    webhookToken: { type: String, required: true, unique: true },
    /**
     * How often to poll the provider for new leads, in minutes. Null means "use the platform
     * default", so an organization that never expresses a preference follows the deployment's
     * setting rather than being frozen at whatever it was on the day they connected. 0 turns
     * polling off for this organization alone.
     *
     * Kept beside the integration rather than inside `connection` on purpose: `connection` is
     * wiped when someone disconnects, and a preference should survive a reconnect.
     */
    syncMinutes: { type: Number, default: null, min: 0, max: 1440 },
    /**
     * What an OAuth connection produced. Kept as real fields rather than loose keys in `config`
     * because two of them do actual work: `externalId` is how an inbound webhook finds the right
     * tenant (Meta addresses us by page id, not by our token), and `expiresAt` is what lets the
     * UI warn before a token dies instead of after leads have already stopped arriving.
     */
    connection: {
      /** Page id for Meta. Indexed, since every inbound lead is routed by it. */
      externalId: { type: String, default: null },
      externalName: { type: String, default: null },
      /** The person who authorised, for "connected by Rahul on 3 March". */
      accountId: { type: String, default: null },
      accountName: { type: String, default: null },
      scopes: { type: [String], default: [] },
      connectedAt: { type: Date, default: null },
      connectedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
      /** Null means a token Meta reports as non-expiring. */
      expiresAt: { type: Date, default: null },
      /** Set when the platform tells us the token is dead and only a reconnect will fix it. */
      needsReconnect: { type: Boolean, default: false },
      lastImportAt: { type: Date, default: null },
    },
    stats: {
      received: { type: Number, default: 0 },
      created: { type: Number, default: 0 },
      duplicates: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
    },
    lastLeadAt: { type: Date },
    lastError: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

integrationSchema.index({ organization: 1, provider: 1 }, { unique: true });
// Inbound webhooks from a shared platform app arrive addressed by the provider's own id
// (a Meta page id), so that lookup has to be indexed rather than a scan of every tenant.
integrationSchema.index({ provider: 1, "connection.externalId": 1 });

export type IntegrationDocument = InferSchemaType<typeof integrationSchema> & { _id: Types.ObjectId };

/** The same thing still attached to Mongoose — use this where the document is saved, not just read. */
export type IntegrationHydrated = HydratedDocument<InferSchemaType<typeof integrationSchema>>;

/** The OAuth connection block, for code that builds one field by field. */
export type IntegrationConnection = NonNullable<IntegrationDocument["connection"]>;

export const Integration = model("Integration", integrationSchema);
