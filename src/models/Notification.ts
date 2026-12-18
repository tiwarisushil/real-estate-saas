import { Schema, model, Types, InferSchemaType } from "mongoose";

/** What happened. Kept small on purpose — each one has to earn a line in the bell. */
export const NOTIFICATION_TYPES = ["lead_assigned", "lead_unassigned", "lead_status_changed"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * One thing one person needs to know about, and whether they have seen it yet.
 *
 * Deliberately per-recipient rather than a shared feed with a read-marker table: the unread
 * count is the whole point of the bell, and counting rows for one user is a single indexed
 * query. It also means a notification can be worded for the person receiving it — "you were
 * given this lead" rather than "a lead moved".
 *
 * This is *not* the audit trail. `ActivityLog` records what staff did for an admin to review
 * later and `LeadActivity` is the lead's own timeline; both are permanent and organization-
 * wide. This is a short-lived, personal "you need to look at this", and it self-prunes.
 */
const notificationSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    /** Who this is for. Every query is scoped to this and the organization together. */
    recipient: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Who caused it. Null for anything the system did on its own, like a captured lead. */
    actor: { type: Schema.Types.ObjectId, ref: "User", default: null },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    /** The headline, already written for the recipient — "Priya Nair moved to Site visit done". */
    title: { type: String, required: true },
    /** The supporting line: a remark, a reason, or who did it. */
    body: { type: String },
    /**
     * What to open when the row is clicked. Stored as a type plus an id rather than a URL so
     * the frontend keeps control of its own routes.
     */
    entityType: { type: String, enum: ["Lead"], default: "Lead" },
    entityId: { type: Schema.Types.ObjectId },
    /** Null until seen. A date rather than a boolean — "when" costs nothing extra to keep. */
    readAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// The bell's two queries: the unread count, and the most recent page for one person.
notificationSchema.index({ organization: 1, recipient: 1, readAt: 1 });
notificationSchema.index({ organization: 1, recipient: 1, createdAt: -1 });
/*
 * How long a notification survives before Mongo removes it.
 *
 * Exported because `config/indexes.ts` has to reconcile the live index against this number:
 * Mongo will not redefine a TTL in place on its own, so changing this value here without
 * that reconciliation would leave the old expiry running and the change would look applied
 * while doing nothing.
 */
export const NOTIFICATION_RETENTION_DAYS = 10;

/*
 * Self-pruning. A notification is a prompt, not a record — everything here is also in the
 * lead's own timeline, which keeps it permanently. Without this the collection grows by one
 * row per recipient per change, forever, and it is the fastest-growing collection in the app.
 */
notificationSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 }
);

export type NotificationDocument = InferSchemaType<typeof notificationSchema> & { _id: Types.ObjectId };

export const Notification = model("Notification", notificationSchema);
