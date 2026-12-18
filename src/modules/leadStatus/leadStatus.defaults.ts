import { LeadStatus } from "../../models/LeadStatus";
import type { StatusStage } from "../../models/LeadStatus";

interface DefaultStatus {
  key: string;
  label: string;
  color: string;
  stage: StatusStage;
  isDefault?: boolean;
  requiresRemark?: boolean;
  schedulesVisit?: boolean;
  completesVisit?: boolean;
  convertsToBuyer?: boolean;
}

/**
 * The pipeline every organization starts with — the statuses that were hardcoded on `Lead`
 * before pipelines became per-tenant. Orgs rename, recolour, reorder, retire, or add to these.
 */
export const DEFAULT_LEAD_STATUSES: DefaultStatus[] = [
  { key: "new", label: "New", color: "#3b82f6", stage: "open", isDefault: true },
  { key: "contacted", label: "Contacted", color: "#6366f1", stage: "open" },
  { key: "qualified", label: "Qualified", color: "#8b5cf6", stage: "open" },
  { key: "site_visit_scheduled", label: "Site visit scheduled", color: "#0ea5e9", stage: "open", schedulesVisit: true },
  {
    key: "site_visit_done",
    label: "Site visit done",
    color: "#14b8a6",
    stage: "open",
    completesVisit: true,
  },
  /*
   * Almost nobody buys a flat off one viewing. The second trip — usually with a spouse or
   * parents, often to see a specific unit again — is a distinct stage with its own booking,
   * and squeezing it back through "Site visit scheduled" loses the fact that it is a
   * returning buyer rather than a fresh one.
   */
  {
    key: "revisit_scheduled",
    label: "Revisit scheduled",
    color: "#06b6d4",
    stage: "open",
    schedulesVisit: true,
  },
  { key: "negotiation", label: "Negotiation", color: "#f59e0b", stage: "open" },
  { key: "booking", label: "Booking", color: "#10b981", stage: "won", convertsToBuyer: true },
  { key: "lost", label: "Lost", color: "#ef4444", stage: "lost", requiresRemark: true },
  { key: "junk", label: "Junk", color: "#94a3b8", stage: "lost", requiresRemark: true },
];

/**
 * Gives an org the default pipeline if it has none. Safe to call repeatedly: it's a no-op
 * once any status exists, so customised pipelines are never overwritten.
 *
 * Called both when an org is created and lazily on first read, which is what backfills the
 * organizations that already existed when pipelines were still a shared enum.
 */
export async function ensureLeadStatuses(orgId: string): Promise<void> {
  const existing = await LeadStatus.countDocuments({ organization: orgId });
  if (existing > 0) return;

  await LeadStatus.insertMany(
    DEFAULT_LEAD_STATUSES.map((status, index) => ({
      ...status,
      organization: orgId,
      order: index,
      isSystem: true,
      isActive: true,
    }))
  );
}

/**
 * Brings organizations seeded before a default changed up to date.
 *
 * `ensureLeadStatuses` is a no-op once an org has any status at all, so a new default stage
 * or flag would otherwise only ever reach organizations created afterwards. Every step here
 * is written to be safe to run on every boot and to leave a customised pipeline alone.
 */
export async function backfillLeadStatusDefaults(): Promise<{
  flagged: number;
  completing: number;
  revisitAdded: number;
  converting: number;
}> {
  // 1. The visit-booking flag on the original site-visit stage.
  const flagged = await LeadStatus.updateMany(
    { key: "site_visit_scheduled", isSystem: true, schedulesVisit: { $exists: false } },
    { $set: { schedulesVisit: true } }
  );

  // 1b. The matching flag on the stage that closes a visit off.
  const completing = await LeadStatus.updateMany(
    { key: "site_visit_done", isSystem: true, completesVisit: { $exists: false } },
    { $set: { completesVisit: true } }
  );

  // 2. The revisit stage, slotted in after "Site visit done" rather than appended to the
  //    end — a pipeline is read in order, and a revisit stage sitting after "Booking" would
  //    describe a sequence nobody follows.
  const anchors = await LeadStatus.find({ key: "site_visit_done", isSystem: true })
    .select("organization order")
    .lean();

  let revisitAdded = 0;
  for (const anchor of anchors) {
    const exists = await LeadStatus.exists({
      organization: anchor.organization,
      key: "revisit_scheduled",
    });
    if (exists) continue;

    const at = (anchor.order ?? 0) + 1;
    await LeadStatus.updateMany(
      { organization: anchor.organization, order: { $gte: at } },
      { $inc: { order: 1 } }
    );
    await LeadStatus.create({
      organization: anchor.organization,
      key: "revisit_scheduled",
      label: "Revisit scheduled",
      color: "#06b6d4",
      stage: "open",
      order: at,
      schedulesVisit: true,
      isSystem: true,
      isActive: true,
    });
    revisitAdded += 1;
  }

  /*
   * 3. Every won stage offers to create the buyer.
   *
   * Keyed on `stage: "won"` rather than on the seeded "booking" key, because an org that has
   * renamed or added its own closing stage means that one too — the stage is what carries the
   * meaning, the key is just what it was first called. Only where the flag has never been set,
   * so an org that deliberately turned it off stays off.
   */
  const converting = await LeadStatus.updateMany(
    { stage: "won", convertsToBuyer: { $exists: false } },
    { $set: { convertsToBuyer: true } }
  );

  return {
    flagged: flagged.modifiedCount,
    completing: completing.modifiedCount,
    revisitAdded,
    converting: converting.modifiedCount,
  };
}
