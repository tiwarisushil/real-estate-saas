import { Types } from "mongoose";
import { z } from "zod";
import { ActivityLog } from "../../models/ActivityLog";
import { listActivityQuerySchema } from "./activityLog.validation";

const POPULATE = { path: "performedBy", select: "firstName lastName email" } as const;

/**
 * Escapes a search term so it matches literally.
 *
 * The summaries this log writes are full of regex metacharacters — "Updated Priya (role: X
 * -> Y)", 'Changed permissions on "Site Head (North)" (3 -> 7)'. Passed through raw, a
 * bracket crashes the query with a 500 and a parenthesised phrase silently matches nothing,
 * so search was broken for exactly the text the feature itself produces.
 */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function listActivity(orgId: string, query: z.infer<typeof listActivityQuerySchema>) {
  const filter: Record<string, unknown> = { organization: new Types.ObjectId(orgId) };
  if (query.module) filter.module = query.module;
  if (query.action) filter.action = query.action;
  if (query.performedBy) filter.performedBy = new Types.ObjectId(query.performedBy);
  if (query.search) filter.summary = { $regex: escapeRegex(query.search), $options: "i" };
  if (query.from || query.to) {
    filter.createdAt = {
      ...(query.from ? { $gte: query.from } : {}),
      // Inclusive of the whole "to" day, since a date picker gives midnight.
      ...(query.to ? { $lt: new Date(query.to.getTime() + 24 * 60 * 60 * 1000) } : {}),
    };
  }

  const skip = (query.page - 1) * query.limit;
  const [entries, total] = await Promise.all([
    ActivityLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(query.limit)
      .populate([POPULATE])
      .lean(),
    ActivityLog.countDocuments(filter),
  ]);

  return {
    entries,
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}
