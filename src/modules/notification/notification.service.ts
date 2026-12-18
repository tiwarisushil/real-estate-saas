import { Types } from "mongoose";
import { z } from "zod";
import { Notification } from "../../models/Notification";
import { listNotificationsQuerySchema, markReadSchema } from "./notification.validation";

/**
 * Every query in this file is keyed on organization *and* recipient together. A notification
 * is addressed to one person: there is no "read someone else's" case to permission, so the
 * scope is the identity of the caller rather than anything a role grants.
 */
function mine(orgId: string, userId: string) {
  return { organization: new Types.ObjectId(orgId), recipient: new Types.ObjectId(userId) };
}

export async function listNotifications(
  orgId: string,
  userId: string,
  query: z.infer<typeof listNotificationsQuerySchema>
) {
  const filter: Record<string, unknown> = { ...mine(orgId, userId) };
  if (query.unreadOnly) filter.readAt = null;

  const skip = (query.page - 1) * query.limit;
  const [notifications, total, unread] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(query.limit)
      .populate("actor", "firstName lastName")
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ ...mine(orgId, userId), readAt: null }),
  ]);

  return {
    notifications,
    meta: { page: query.page, limit: query.limit, total, unread, totalPages: Math.ceil(total / query.limit) },
  };
}

/** Just the badge number. Polled far more often than the list, so it stays a bare count. */
export async function unreadCount(orgId: string, userId: string) {
  return Notification.countDocuments({ ...mine(orgId, userId), readAt: null });
}

export async function markRead(orgId: string, userId: string, body: z.infer<typeof markReadSchema>) {
  const filter: Record<string, unknown> = { ...mine(orgId, userId), readAt: null };
  if (body.ids?.length) filter._id = { $in: body.ids.map((id) => new Types.ObjectId(id)) };

  const result = await Notification.updateMany(filter, { $set: { readAt: new Date() } });
  return { marked: result.modifiedCount, unread: await unreadCount(orgId, userId) };
}
