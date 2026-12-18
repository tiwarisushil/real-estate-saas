import { z } from "zod";
import { INTEREST_LEVELS, VISIT_STATUSES } from "../../models/SiteVisit";
import { objectId, optionalId } from "../../utils/validators";

/** The "where" half of a visit — shared by scheduling and editing. */
const placeFields = {
  meetingPoint: z.string().trim().max(160).optional(),
  address: z.string().trim().max(300).optional(),
  pickupRequired: z.boolean().optional(),
  pickupAddress: z.string().trim().max(300).optional(),
};

export const createSiteVisitSchema = z
  .object({
    lead: objectId,
    project: objectId,
    properties: z.array(objectId).max(20).optional(),
    assignedTo: objectId,
    /** When. Date and time together — a visit without a time is not a booking. */
    scheduledDate: z.coerce.date(),
    durationMinutes: z.number().int().min(15).max(480).optional(),
    partySize: z.number().int().min(1).max(50).optional(),
    notes: z.string().trim().max(2000).optional(),
    ...placeFields,
  })
  .refine((v) => !v.pickupRequired || Boolean(v.pickupAddress?.trim()), {
    message: "Give the pickup address when a pickup is needed",
    path: ["pickupAddress"],
  });

/**
 * Editing details, not status. Moving between statuses goes through the dedicated endpoint
 * so the fields each transition requires can actually be required.
 */
export const updateSiteVisitSchema = z.object({
  project: optionalId,
  properties: z.array(objectId).max(20).optional(),
  assignedTo: optionalId,
  scheduledDate: z.coerce.date().optional(),
  durationMinutes: z.number().int().min(15).max(480).optional(),
  partySize: z.number().int().min(1).max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  ...placeFields,
});

/**
 * One transition per shape. Completing needs an outcome, cancelling and a no-show need a
 * reason, and rescheduling needs the new slot — a single loose "set status" endpoint could
 * not enforce any of that.
 */
export const transitionSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("confirmed"), note: z.string().trim().max(500).optional() }),
  z.object({
    status: z.literal("completed"),
    /** Defaults to now — they were just here. */
    actualDate: z.coerce.date().optional(),
    interestLevel: z.enum(INTEREST_LEVELS),
    rating: z.number().int().min(1).max(5).optional(),
    feedback: z.string().trim().max(2000).optional(),
    customerRemarks: z.string().trim().max(2000).optional(),
  }),
  z.object({
    status: z.literal("cancelled"),
    reason: z.string().trim().min(1, "Say why the visit was cancelled").max(500),
  }),
  z.object({
    status: z.literal("no_show"),
    reason: z.string().trim().min(1, "Note what happened").max(500),
  }),
  z.object({
    status: z.literal("rescheduled"),
    scheduledDate: z.coerce.date(),
    assignedTo: optionalId,
    reason: z.string().trim().min(1, "Say why it moved").max(500),
  }),
]);

/** Removing a photo. The URL is checked against the visit's own list, so it cannot reach elsewhere. */
export const removePhotoSchema = z.object({
  url: z.string().trim().min(1, "Which photo?"),
});

export const listSiteVisitsQuerySchema = z.object({
  search: z.string().optional(),
  status: z.enum(VISIT_STATUSES).optional(),
  project: objectId.optional(),
  assignedTo: objectId.optional(),
  lead: objectId.optional(),
  /** Calendar window. Inclusive of `from`, exclusive of `to`. */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  /** Hides finished visits so the working list is only what still needs doing. */
  openOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(25),
});
