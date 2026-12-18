import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";

/** $in has a practical ceiling; a big tenant's backlog goes through in slices. */
const BATCH = 1000;

/**
 * Gives every lead created before `statusChangedAt` existed a truthful value for it.
 *
 * Two passes, cheapest first. Creation time is the floor — a lead that has never moved has
 * been in its opening stage since it arrived — and then anything with a real stage move on
 * its timeline is corrected to the date of the last one. Doing it the other way round would
 * mean one aggregation over every activity row in the database to answer a question most
 * leads settle on their own.
 *
 * Only leads genuinely missing the field are touched. The schema default writes it on every
 * lead saved from now on, so this shrinks to nothing and then costs one indexed count.
 *
 * `withDeleted` on the read: an archived lead still shows in the recycle bin with its dates,
 * and the schema's read filter would otherwise hide exactly the rows that need fixing. The
 * write needs no such flag — the filter is only installed on find/count/distinct.
 */
export async function backfillLeadStatusChangedAt(): Promise<number> {
  const missing = await Lead.find({ statusChangedAt: { $exists: false } })
    .setOptions({ withDeleted: true })
    .select("_id")
    .lean();

  if (missing.length === 0) return 0;

  const ids = missing.map((lead) => lead._id);

  for (let i = 0; i < ids.length; i += BATCH) {
    const slice = ids.slice(i, i + BATCH);

    // 1. The floor: when the lead arrived. An update pipeline so the value is copied
    //    field-to-field inside Mongo rather than read out and written back one lead at a time.
    await Lead.updateMany({ _id: { $in: slice } }, [{ $set: { statusChangedAt: "$createdAt" } }]);

    // 2. The correction: the last time the stage actually moved, where the timeline says so.
    const lastMoves = await LeadActivity.aggregate<{ _id: unknown; at: Date }>([
      { $match: { lead: { $in: slice }, type: "status_change" } },
      { $group: { _id: "$lead", at: { $max: "$createdAt" } } },
    ]);

    if (lastMoves.length > 0) {
      await Lead.bulkWrite(
        lastMoves.map((row) => ({
          updateOne: {
            filter: { _id: row._id },
            update: { $set: { statusChangedAt: row.at } },
          },
        }))
      );
    }
  }

  console.log(`Backfilled the last stage-change date on ${ids.length} lead(s)`);
  return ids.length;
}
