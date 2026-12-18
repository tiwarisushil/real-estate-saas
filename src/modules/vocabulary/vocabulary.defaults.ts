import { Vocabulary, VOCABULARY_KINDS, type VocabularyKind } from "../../models/Vocabulary";

interface DefaultEntry {
  key: string;
  label: string;
  color?: string;
  /** property_status only — see `Vocabulary.requiresBuyer`. */
  requiresBuyer?: boolean;
  /** lead_lost_reason only — see `Vocabulary.requiresNote`. */
  requiresNote?: boolean;
  /** lead_source only — see `Vocabulary.requiresContact`. */
  requiresContact?: boolean;
}

/**
 * The values that used to be hardcoded mongoose enums. Every organization is seeded with
 * these so nothing changes for an existing tenant; from there they rename, recolour,
 * reorder, retire and add their own.
 *
 * Keys must not drift: `providers.ts` writes "facebook", "google_ads" and "website"
 * directly on captured leads, and existing documents reference the rest.
 */
export const VOCABULARY_DEFAULTS: Record<VocabularyKind, DefaultEntry[]> = {
  lead_source: [
    { key: "website", label: "Website", color: "#2563eb" },
    { key: "facebook", label: "Facebook", color: "#1877f2" },
    { key: "google_ads", label: "Google Ads", color: "#ea4335" },
    { key: "whatsapp", label: "WhatsApp", color: "#25d366" },
    { key: "referral", label: "Referral", color: "#8b5cf6", requiresContact: true },
    { key: "walk_in", label: "Walk-in", color: "#14b8a6" },
    { key: "broker", label: "Broker", color: "#f59e0b", requiresContact: true },
    { key: "campaign", label: "Campaign", color: "#ec4899" },
    { key: "manual", label: "Manual", color: "#64748b" },
    { key: "99acres", label: "99acres", color: "#c026d3" },
    { key: "magicbricks", label: "MagicBricks", color: "#dc2626" },
    { key: "housing", label: "Housing.com", color: "#0ea5e9" },
    { key: "nobroker", label: "NoBroker", color: "#ef4444" },
    { key: "other", label: "Other", color: "#94a3b8" },
  ],
  lead_priority: [
    { key: "hot", label: "Hot", color: "#ef4444" },
    { key: "warm", label: "Warm", color: "#f59e0b" },
    { key: "medium", label: "Medium", color: "#64748b" },
    { key: "cold", label: "Cold", color: "#0ea5e9" },
  ],
  /*
   * Why deals die. Fixed enough to count, editable because every builder loses deals for
   * their own reasons — a plotted-development seller hears "wanted possession sooner"
   * far less often than an under-construction tower does.
   */
  lead_lost_reason: [
    { key: "budget", label: "Budget too high", color: "#ef4444" },
    { key: "bought_elsewhere", label: "Bought from a competitor", color: "#dc2626" },
    { key: "location", label: "Location did not suit", color: "#f59e0b" },
    { key: "loan_rejected", label: "Home loan rejected", color: "#a855f7" },
    { key: "possession_timeline", label: "Possession too far out", color: "#6366f1" },
    { key: "unit_unavailable", label: "Wanted a unit we don't have", color: "#0ea5e9" },
    { key: "not_reachable", label: "Could not be reached", color: "#64748b" },
    { key: "just_enquiring", label: "Only enquiring, not buying", color: "#94a3b8" },
    { key: "postponed", label: "Postponed the decision", color: "#14b8a6" },
    { key: "other", label: "Other", color: "#78716c", requiresNote: true },
  ],
  property_status: [
    { key: "available", label: "Available", color: "#10b981" },
    { key: "reserved", label: "Reserved", color: "#f59e0b", requiresBuyer: true },
    { key: "booked", label: "Booked", color: "#3b82f6", requiresBuyer: true },
    { key: "sold", label: "Sold", color: "#6366f1", requiresBuyer: true },
    { key: "blocked", label: "Blocked", color: "#94a3b8" },
  ],
  project_type: [
    { key: "residential", label: "Residential", color: "#2563eb" },
    { key: "commercial", label: "Commercial", color: "#6366f1" },
    { key: "plotted", label: "Plotted", color: "#14b8a6" },
    { key: "mixed_use", label: "Mixed use", color: "#8b5cf6" },
    { key: "villa", label: "Villa", color: "#f59e0b" },
  ],
  /*
   * What a unit has beyond its bedroom count — the lines that sit under "3 BHK" on a sales
   * sheet and decide whether a buyer even comes to see it. A puja room or a servant room is
   * often the whole reason one flat is picked over an identical one two floors up.
   *
   * A pick-list rather than free text because these are the things buyers ask for by name,
   * so they have to be countable and comparable across units. Editable because the list is
   * regional and segment-specific: a Pune builder sells a "dry balcony", a Gurgaon one
   * never mentions it, and a plotted developer needs none of this.
   */
  unit_feature: [
    { key: "servant_room", label: "Servant room", color: "#64748b" },
    { key: "servant_toilet", label: "Servant toilet", color: "#64748b" },
    { key: "study_room", label: "Study room", color: "#64748b" },
    { key: "puja_room", label: "Puja room", color: "#64748b" },
    { key: "store_room", label: "Store room", color: "#64748b" },
    { key: "utility_area", label: "Utility area", color: "#64748b" },
    { key: "powder_room", label: "Powder room", color: "#64748b" },
    { key: "dry_balcony", label: "Dry balcony", color: "#64748b" },
    { key: "walk_in_wardrobe", label: "Walk-in wardrobe", color: "#64748b" },
    { key: "modular_kitchen", label: "Modular kitchen", color: "#f59e0b" },
    { key: "private_terrace", label: "Private terrace", color: "#14b8a6" },
    { key: "private_garden", label: "Private garden", color: "#14b8a6" },
    { key: "private_pool", label: "Private pool", color: "#14b8a6" },
    { key: "corner_unit", label: "Corner unit", color: "#0ea5e9" },
    { key: "park_facing", label: "Park facing", color: "#0ea5e9" },
    { key: "vastu_compliant", label: "Vastu compliant", color: "#8b5cf6" },
  ],
  project_status: [
    { key: "upcoming", label: "Upcoming", color: "#8b5cf6" },
    { key: "under_construction", label: "Under construction", color: "#f59e0b" },
    { key: "ready_to_move", label: "Ready to move", color: "#10b981" },
    { key: "completed", label: "Completed", color: "#64748b" },
  ],
};

/**
 * Gives an org the default entries for any kind it has none of. Safe to call repeatedly
 * and per-kind, so adding a new vocabulary later backfills without touching the others.
 */
export async function ensureVocabulary(orgId: string, kind?: VocabularyKind): Promise<void> {
  const kinds = kind ? [kind] : [...VOCABULARY_KINDS];

  for (const k of kinds) {
    const existing = await Vocabulary.countDocuments({ organization: orgId, kind: k });
    if (existing > 0) continue;

    await Vocabulary.insertMany(
      VOCABULARY_DEFAULTS[k].map((entry, index) => ({
        ...entry,
        organization: orgId,
        kind: k,
        order: index,
        isSystem: true,
        isActive: true,
      }))
    );
  }
}

/**
 * Orgs seeded before `requiresBuyer` existed have property statuses with the flag unset.
 * Turn it on for the three that always held a buyer, leaving anything an org added itself
 * alone — that is their call to make in Settings.
 */
const BUYER_HOLDING_KEYS = ["reserved", "booked", "sold"];

/**
 * Sources that arrive through a person, for organizations seeded before the flag existed.
 * Only the built-in two: anything an org added itself is their call, not ours to guess at.
 */
const CONTACT_SOURCE_KEYS = ["broker", "referral"];

export async function backfillLeadSourceFlags(): Promise<void> {
  const result = await Vocabulary.updateMany(
    {
      kind: "lead_source",
      key: { $in: CONTACT_SOURCE_KEYS },
      isSystem: true,
      requiresContact: { $exists: false },
    },
    { $set: { requiresContact: true } }
  );
  if (result.modifiedCount > 0) {
    console.log(`Marked ${result.modifiedCount} lead sources as needing a contact`);
  }
}

export async function backfillPropertyStatusFlags(): Promise<void> {
  const result = await Vocabulary.updateMany(
    { kind: "property_status", key: { $in: BUYER_HOLDING_KEYS }, isSystem: true, requiresBuyer: { $exists: false } },
    { $set: { requiresBuyer: true } }
  );
  if (result.modifiedCount > 0) {
    console.log(`Marked ${result.modifiedCount} property statuses as buyer-holding`);
  }
}
