import { Model, Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { Project } from "../../models/Project";
import { Property } from "../../models/Property";
import { Vocabulary, type VocabularyKind } from "../../models/Vocabulary";
import { ApiError } from "../../utils/ApiError";
import { slugify } from "../../utils/slugify";
import { ensureVocabulary } from "./vocabulary.defaults";
import {
  createVocabularySchema,
  deleteVocabularySchema,
  reorderVocabularySchema,
  updateVocabularySchema,
} from "./vocabulary.validation";

export { ensureVocabulary };

interface VocabularyRef {
  model: Model<never>;
  field: string;
  isArray?: boolean;
}

/**
 * Where each vocabulary is referenced. Used both to count usage and to move records off an
 * entry before it's deleted, so nothing is ever left pointing at a key that no longer resolves.
 *
 * A list rather than one entry per kind, because a kind can have more than one owner:
 * "project_type" now labels both the stock a builder has and the stock a lead is asking for.
 * With a single reference, retiring "Commercial" would have moved the projects across and
 * left every lead still pointing at a key that no longer existed.
 */
const REFERENCES: Record<VocabularyKind, VocabularyRef[]> = {
  lead_source: [{ model: Lead as unknown as Model<never>, field: "source" }],
  lead_priority: [{ model: Lead as unknown as Model<never>, field: "priority" }],
  lead_lost_reason: [{ model: Lead as unknown as Model<never>, field: "lostReasonKey" }],
  property_status: [{ model: Property as unknown as Model<never>, field: "status" }],
  // Both hold several at once, so counting and reassignment work per element, not per document.
  project_type: [
    { model: Project as unknown as Model<never>, field: "projectTypes", isArray: true },
    { model: Lead as unknown as Model<never>, field: "interestedTypes", isArray: true },
  ],
  project_status: [{ model: Project as unknown as Model<never>, field: "status" }],
  unit_feature: [{ model: Property as unknown as Model<never>, field: "features", isArray: true }],
};

export async function listVocabulary(orgId: string, kind: VocabularyKind, opts: { activeOnly?: boolean } = {}) {
  await ensureVocabulary(orgId, kind);
  const filter: Record<string, unknown> = { organization: new Types.ObjectId(orgId), kind };
  if (opts.activeOnly) filter.isActive = true;
  return Vocabulary.find(filter).sort({ order: 1, createdAt: 1 }).lean();
}

/** Keys a record may currently be set to — the whitelist for writes. */
export async function activeKeys(orgId: string, kind: VocabularyKind): Promise<string[]> {
  const entries = await listVocabulary(orgId, kind, { activeOnly: true });
  return entries.map((e) => e.key);
}

/** Throws unless `key` is a live entry of this kind for this org. */
export async function assertAllowed(orgId: string, kind: VocabularyKind, key: string) {
  await ensureVocabulary(orgId, kind);
  const entry = await Vocabulary.findOne({ organization: orgId, kind, key });
  if (!entry) {
    throw new ApiError(400, `"${key}" is not a configured ${kind.replace(/_/g, " ")} for this organization`);
  }
  if (!entry.isActive) {
    throw new ApiError(400, `"${entry.label}" has been retired and can no longer be set`);
  }
  return entry;
}

/** How many records sit on each entry — the counts shown beside the settings list. */
export async function usage(orgId: string, kind: VocabularyKind) {
  const totals: Record<string, number> = {};
  // Summed across every owner: the count beside "Commercial" should say how many records
  // would be affected by retiring it, not how many of one of them would.
  for (const ref of REFERENCES[kind]) {
    const rows = await ref.model.aggregate<{ _id: string; count: number }>([
      { $match: { organization: new Types.ObjectId(orgId) } },
      // Without the unwind an array field groups by the whole combination, so a project that
      // is both residential and plotted would count towards neither on its own.
      ...(ref.isArray ? [{ $unwind: `$${ref.field}` }] : []),
      { $group: { _id: `$${ref.field}`, count: { $sum: 1 } } },
    ]);
    for (const r of rows) {
      if (r._id) totals[r._id] = (totals[r._id] ?? 0) + r.count;
    }
  }
  return totals;
}

async function uniqueKeyFor(orgId: string, kind: VocabularyKind, label: string): Promise<string> {
  const base = slugify(label) || "item";
  let key = base;
  let suffix = 2;
  while (await Vocabulary.exists({ organization: orgId, kind, key })) {
    key = `${base}-${suffix}`;
    suffix += 1;
  }
  return key;
}

export async function createEntry(orgId: string, body: z.infer<typeof createVocabularySchema>) {
  await ensureVocabulary(orgId, body.kind);

  const last = await Vocabulary.findOne({ organization: orgId, kind: body.kind }).sort({ order: -1 }).lean();

  return Vocabulary.create({
    organization: orgId,
    kind: body.kind,
    key: await uniqueKeyFor(orgId, body.kind, body.label),
    label: body.label,
    color: body.color ?? "#64748b",
    requiresBuyer: body.kind === "property_status" ? (body.requiresBuyer ?? false) : false,
    requiresContact: body.kind === "lead_source" ? (body.requiresContact ?? false) : false,
    order: last ? last.order + 1 : 0,
    isSystem: false,
    isActive: true,
  });
}

export async function updateEntry(orgId: string, id: string, body: z.infer<typeof updateVocabularySchema>) {
  const entry = await Vocabulary.findOne({ _id: id, organization: orgId });
  if (!entry) {
    throw new ApiError(404, "Entry not found");
  }

  // `key` is never reassigned — records reference it, and a rename is a label change.
  Object.assign(entry, body);
  await entry.save();
  return entry;
}

export async function reorderEntries(orgId: string, body: z.infer<typeof reorderVocabularySchema>) {
  const owned = await Vocabulary.countDocuments({
    organization: orgId,
    kind: body.kind,
    _id: { $in: body.ids },
  });
  if (owned !== body.ids.length) {
    throw new ApiError(400, "Reorder list contains an entry from another organization or kind");
  }

  await Vocabulary.bulkWrite(
    body.ids.map((id, index) => ({
      updateOne: { filter: { _id: id, organization: orgId }, update: { $set: { order: index } } },
    }))
  );

  return listVocabulary(orgId, body.kind);
}

/**
 * Deletes a custom entry, moving every record referencing it onto `reassignTo` first.
 * Seeded entries are retired rather than deleted — integrations write fixed source keys,
 * so removing one would break capture silently.
 */
export async function deleteEntry(orgId: string, id: string, body: z.infer<typeof deleteVocabularySchema>) {
  const entry = await Vocabulary.findOne({ _id: id, organization: orgId });
  if (!entry) {
    throw new ApiError(404, "Entry not found");
  }
  if (entry.isSystem) {
    throw new ApiError(400, "Built-in entries can be renamed or retired, but not deleted");
  }

  const target = await Vocabulary.findOne({ _id: body.reassignTo, organization: orgId, kind: entry.kind });
  if (!target) {
    throw new ApiError(400, "Reassignment target is not an entry of the same kind");
  }
  if (target._id.equals(entry._id)) {
    throw new ApiError(400, "Cannot reassign records to the entry being deleted");
  }

  // Every owner of this kind, so nothing is left pointing at the key about to disappear.
  let recordsMoved = 0;
  for (const ref of REFERENCES[entry.kind as VocabularyKind]) {
    const holders = { organization: new Types.ObjectId(orgId), [ref.field]: entry.key };

    if (ref.isArray) {
      /*
       * Two passes, add before remove. `$set` would replace the whole array with one key and
       * silently drop a project's other types; `$addToSet` first means a project that already
       * carries the target does not end up with it twice, and the `$pull` afterwards is what
       * actually retires the old key.
       */
      await ref.model.updateMany(holders as never, { $addToSet: { [ref.field]: target.key } } as never);
      const moved = await ref.model.updateMany(holders as never, { $pull: { [ref.field]: entry.key } } as never);
      recordsMoved += moved.modifiedCount;
    } else {
      const moved = await ref.model.updateMany(holders as never, { $set: { [ref.field]: target.key } } as never);
      recordsMoved += moved.modifiedCount;
    }
  }
  await entry.deleteOne();

  return { deleted: entry.key, reassignedTo: target.key, recordsMoved };
}
