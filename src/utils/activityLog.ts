import { Request } from "express";
import { Types } from "mongoose";
import { ActivityLog } from "../models/ActivityLog";

export const ACTIVITY_MODULES = ["auth", "users", "roles", "settings"] as const;
export type ActivityModule = (typeof ACTIVITY_MODULES)[number];

interface RecordActivityInput {
  organization: string | Types.ObjectId | null;
  performedBy: string | Types.ObjectId;
  module: ActivityModule;
  action: string;
  entityId: string | Types.ObjectId;
  entityType: string;
  summary: string;
  oldData?: unknown;
  newData?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Writes one audit row. Never throws — a login, a role change, a disabled account all have
 * to succeed whether or not the audit write does, so a failure here is swallowed and logged
 * to the console rather than surfaced to the caller as a failed request.
 */
export async function recordActivity(input: RecordActivityInput): Promise<void> {
  try {
    await ActivityLog.create({
      organization: input.organization || null,
      performedBy: input.performedBy,
      module: input.module,
      action: input.action,
      entityId: input.entityId,
      entityType: input.entityType,
      summary: input.summary,
      oldData: input.oldData,
      newData: input.newData,
      ipAddress: input.ip || undefined,
      userAgent: input.userAgent || undefined,
    });
  } catch (err) {
    console.error("Failed to write activity log:", err);
  }
}

/**
 * The caller's address, preferring the forwarded header — this app sits behind Render's
 * proxy, so `req.ip` alone is the load balancer's address, not the visitor's.
 */
export function clientIp(req: Request): string | undefined {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip;
}

export function clientUserAgent(req: Request): string | undefined {
  const ua = req.headers["user-agent"];
  return typeof ua === "string" ? ua.slice(0, 300) : undefined;
}

/**
 * Only the fields that actually changed, both sides — the point of an audit row is showing
 * what moved, and a full before/after dump of an unrelated 40-field document buries that in
 * noise nobody will read.
 */
export function diff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>
): { oldData: Record<string, unknown>; newData: Record<string, unknown> } | null {
  const oldData: Record<string, unknown> = {};
  const newData: Record<string, unknown> = {};
  for (const key of Object.keys(after)) {
    const prev = before[key];
    const next = after[key as keyof T];
    if (next === undefined) continue;
    if (JSON.stringify(prev) === JSON.stringify(next)) continue;
    oldData[key] = prev;
    newData[key] = next;
  }
  return Object.keys(newData).length > 0 ? { oldData, newData } : null;
}
