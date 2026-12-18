import { Schema, model, Types, InferSchemaType } from "mongoose";
import { INTEGRATION_PROVIDERS } from "./Integration";

/** Inbound webhook audit log — the only way to debug a live integration misbehaving. */
const integrationEventSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    integration: { type: Schema.Types.ObjectId, ref: "Integration" },
    provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
    payload: { type: Schema.Types.Mixed },
    status: {
      type: String,
      enum: ["received", "created", "duplicate", "failed"],
      default: "received",
    },
    lead: { type: Schema.Types.ObjectId, ref: "Lead" },
    error: { type: String },
    ip: { type: String },
  },
  { timestamps: true }
);

integrationEventSchema.index({ organization: 1, createdAt: -1 });
integrationEventSchema.index({ integration: 1, createdAt: -1 });
// Self-pruning: inbound payloads carry lead PII, so don't keep them forever.
integrationEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export type IntegrationEventDocument = InferSchemaType<typeof integrationEventSchema> & {
  _id: Types.ObjectId;
};

export const IntegrationEvent = model("IntegrationEvent", integrationEventSchema);
