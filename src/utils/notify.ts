import { Types } from "mongoose";
import { Notification, type NotificationType } from "../models/Notification";

type Id = Types.ObjectId | string | null | undefined;

export interface NotifyInput {
  organization: Id;
  /** Who should see this. Duplicates and the actor themselves are dropped. */
  recipients: Id[];
  actor?: Id;
  type: NotificationType;
  title: string;
  body?: string;
  entityId?: Id;
}

/**
 * Writes one notification per recipient.
 *
 * Never throws. A notification is a courtesy on top of an action that has already succeeded
 * — the lead has been reassigned, the stage has moved, the timeline is written. Letting a
 * failed insert here roll that back, or surface as a 500, would trade a real operation for
 * a cosmetic one. It logs and moves on, exactly like `recordActivity`.
 */
export async function notify(input: NotifyInput): Promise<void> {
  try {
    const actorId = input.actor ? String(input.actor) : null;
    // Nobody needs telling about something they just did themselves, and the same person
    // listed twice (owner and creator, say) should still get one line.
    const recipients = Array.from(
      new Set(input.recipients.filter(Boolean).map((r) => String(r)))
    ).filter((r) => r !== actorId);

    if (recipients.length === 0) return;

    await Notification.insertMany(
      recipients.map((recipient) => ({
        organization: input.organization,
        recipient,
        actor: actorId,
        type: input.type,
        title: input.title,
        body: input.body,
        entityType: "Lead",
        entityId: input.entityId ?? undefined,
      }))
    );
  } catch (err) {
    console.error("Failed to write notification", err);
  }
}
