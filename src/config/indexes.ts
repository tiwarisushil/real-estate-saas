import mongoose from "mongoose";
import { NOTIFICATION_RETENTION_DAYS } from "../models/Notification";

/**
 * Indexes whose *options* changed after data already existed. Mongo refuses to redefine an
 * index in place (IndexOptionsConflict), and mongoose's autoIndex only ever creates — so the
 * stale definition has to be dropped explicitly before the new one can be built.
 *
 * Dropping an index never touches documents; the worst case is a slow query until it rebuilds.
 */
const SUPERSEDED: Array<{ collection: string; index: string; reason: string }> = [
  {
    collection: "properties",
    index: "project_1_unitNumber_1",
    // Was a plain unique index. Soft-deleted units must not reserve their unit number
    // forever, so it is now partial on { isActive: true }.
    reason: "unit-number uniqueness now applies to live units only",
  },
  {
    collection: "customers",
    index: "lead_1",
    // Was unique across every customer. Walk-in buyers have no lead at all, so uniqueness
    // is now partial on records where `lead` is actually set.
    reason: "buyers can exist without a lead",
  },
];

/**
 * TTL indexes whose retention has been changed since the index was first built.
 *
 * A separate list from SUPERSEDED because the fix is different: `expireAfterSeconds` can be
 * altered in place with `collMod`, so there is no need to drop the index and leave the
 * collection unindexed while it rebuilds. Mongoose's autoIndex will not do it — `createIndex`
 * with different options on an existing index is an error it swallows — so without this a
 * retention change silently does nothing to a database that already has the old one.
 */
const TTL_CHANGES: Array<{ collection: string; index: string; seconds: number; reason: string }> = [
  {
    collection: "notifications",
    index: "createdAt_1",
    seconds: NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60,
    reason: "notifications are a prompt, not a record — the lead's timeline keeps the history",
  },
];

export async function reconcileIndexes(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) return;

  for (const entry of SUPERSEDED) {
    try {
      const indexes = await db.collection(entry.collection).indexes();
      const existing = indexes.find((i) => i.name === entry.index);
      if (existing && !existing.partialFilterExpression) {
        await db.collection(entry.collection).dropIndex(entry.index);
        console.log(`Dropped superseded index ${entry.collection}.${entry.index} — ${entry.reason}`);
      }
    } catch (err) {
      // A missing collection or index is the normal case on a fresh database.
      const code = (err as { codeName?: string }).codeName;
      if (code !== "NamespaceNotFound" && code !== "IndexNotFound") {
        console.warn(`Could not reconcile ${entry.collection}.${entry.index}:`, (err as Error).message);
      }
    }
  }

  for (const entry of TTL_CHANGES) {
    try {
      const indexes = await db.collection(entry.collection).indexes();
      const existing = indexes.find((i) => i.name === entry.index);
      // Absent is fine: autoIndex builds it with the current value on first use.
      if (!existing || existing.expireAfterSeconds === entry.seconds) continue;

      await db.command({
        collMod: entry.collection,
        index: { name: entry.index, expireAfterSeconds: entry.seconds },
      });
      const days = Math.round(entry.seconds / 86400);
      console.log(
        `Retention for ${entry.collection}.${entry.index} is now ${days} day(s) — ${entry.reason}`
      );
    } catch (err) {
      const code = (err as { codeName?: string }).codeName;
      if (code !== "NamespaceNotFound" && code !== "IndexNotFound") {
        console.warn(`Could not change TTL on ${entry.collection}.${entry.index}:`, (err as Error).message);
      }
    }
  }
}
