import { z } from "zod";
import { Organization } from "../../models/Organization";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";

/**
 * Operational knobs that were previously hardcoded in the services. They live inside
 * `Organization.settings`, which already existed as a Mixed field but only ever held
 * `brandColor`.
 */
export interface OrgSettings {
  /**
   * How far back a matching phone/email counts as a duplicate. 0 means forever, which is
   * the behaviour that was hardcoded before this existed.
   */
  duplicateWindowDays: number;
  /** Fallback owner for leads that arrive with nobody assigned. */
  defaultAssignee: string | null;
  /** Hours a new lead may sit untouched before it's flagged as breaching. */
  followUpSlaHours: number;
  /** Working hours, for SLA maths and (later) scheduling. */
  businessHours: { start: string; end: string };
  brandColor?: string;
}

export const DEFAULT_ORG_SETTINGS: OrgSettings = {
  duplicateWindowDays: 0,
  defaultAssignee: null,
  followUpSlaHours: 24,
  businessHours: { start: "09:30", end: "18:30" },
};

const timeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM, e.g. 09:30");

export const updateOrgSettingsSchema = z.object({
  duplicateWindowDays: z.number().int().min(0).max(3650).optional(),
  defaultAssignee: z.string().nullable().optional(),
  followUpSlaHours: z.number().int().min(1).max(720).optional(),
  businessHours: z.object({ start: timeOfDay, end: timeOfDay }).optional(),
});

/** Stored settings merged over the defaults, so a missing key never reads as undefined. */
export async function getSettings(orgId: string): Promise<OrgSettings> {
  const org = await Organization.findById(orgId).select("settings").lean();
  if (!org) {
    throw new ApiError(404, "Organization not found");
  }
  return { ...DEFAULT_ORG_SETTINGS, ...((org.settings ?? {}) as Partial<OrgSettings>) };
}

export async function updateSettings(orgId: string, body: z.infer<typeof updateOrgSettingsSchema>) {
  if (body.defaultAssignee) {
    const ok = await User.exists({ _id: body.defaultAssignee, organization: orgId });
    if (!ok) throw new ApiError(400, "Default assignee is not a user in this organization");
  }

  const current = await getSettings(orgId);
  const next = { ...current, ...body };

  // Merged rather than replaced — `brandColor` shares this field and is edited elsewhere.
  await Organization.updateOne({ _id: orgId }, { $set: { settings: next } });
  return next;
}
