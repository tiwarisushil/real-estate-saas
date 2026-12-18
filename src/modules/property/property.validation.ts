import { z } from "zod";
import { objectId, optionalId, optionalUrl } from "../../utils/validators";
import { FACINGS } from "../../models/Property";

export const PROPERTY_TYPES = ["flat", "shop", "office", "plot", "villa", "penthouse", "studio"] as const;

/** Property status is a per-org `Vocabulary` key — the service validates it. */
const vocabKey = z.string().trim().min(1).max(60);


/**
 * Asking band for a unit. `max` below `min` is a data-entry slip worth catching here rather
 * than letting it produce a nonsense range on every screen that renders it.
 */
export const priceRangeSchema = z
  .object({
    min: z.number().nonnegative().optional().nullable(),
    max: z.number().nonnegative().optional().nullable(),
  })
  .refine((r) => r.min == null || r.max == null || r.max >= r.min, {
    message: "Maximum price must be at least the minimum price",
    path: ["max"],
  });

/** Attributes shared by every unit created in one go. Reused by the bulk generator. */
const unitAttributes = {
  tower: optionalId,
  block: z.string().trim().max(60).nullish(),
  floor: z.number().int().min(-5).max(200).optional().nullable(),
  propertyType: z.enum(PROPERTY_TYPES),
  category: z.enum(["residential", "commercial"]).optional(),
  bedrooms: z.number().int().min(0).max(20).optional(),
  bathrooms: z.number().int().min(0).max(20).optional(),
  balconies: z.number().int().min(0).max(20).optional(),
  carpetArea: z.number().nonnegative().optional(),
  builtUpArea: z.number().nonnegative().optional(),
  superBuiltUpArea: z.number().nonnegative().optional(),
  plotArea: z.number().nonnegative().optional(),
  facing: z.enum(FACINGS).optional(),
  basePrice: z.number().nonnegative().optional(),
  priceRange: priceRangeSchema.optional(),
  /**
   * Servant room, puja room, study — `unit_feature` vocabulary keys, validated against the
   * org's own list by the service. Capped well above the seeded 16 so an org that words its
   * own list at length is not cut off, and low enough that nobody pastes an essay in.
   */
  features: z.array(vocabKey).max(40).optional(),
};

export const createPropertySchema = z.object({
  project: objectId,
  unitNumber: z.string().trim().min(1).max(30),
  ...unitAttributes,
  floorPlan: optionalUrl(),
  status: vocabKey.optional(),
});

export const updatePropertySchema = createPropertySchema.partial().omit({ project: true });

/**
 * Every status move carries a note. Buyer details ride along on the same call because
 * "Booked" without a buyer is exactly the gap the sales team kept filling in by hand.
 */
export const changeStatusSchema = z.object({
  status: vocabKey,
  note: z.string().trim().min(1, "Say why the status is changing").max(1000),
  buyer: optionalId,
  booking: z
    .object({
      bookedAt: z.coerce.date().optional(),
      bookingAmount: z.number().nonnegative().optional(),
      agreementValue: z.number().nonnegative().optional(),
      soldBy: optionalId,
    })
    .optional(),
});

/** Deletes are soft, and a reason is the whole point of keeping the record. */
export const softDeleteSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason for removing this").max(500),
});

export const listPropertiesQuerySchema = z.object({
  search: z.string().optional(),
  project: objectId.optional(),
  tower: objectId.optional(),
  block: z.string().optional(),
  status: vocabKey.optional(),
  propertyType: z.enum(PROPERTY_TYPES).optional(),
  bedrooms: z.coerce.number().int().optional(),
  minPrice: z.coerce.number().optional(),
  maxPrice: z.coerce.number().optional(),
  buyer: objectId.optional(),
  /**
   * Units booked inside this window. Both ends inclusive, so send an end-of-day for
   * `bookedTo`. Setting either one narrows the list to buyer-holding statuses — see
   * `listProperties`, where the reason is not obvious.
   */
  bookedFrom: z.coerce.date().optional(),
  bookedTo: z.coerce.date().optional(),
  /** Show *only* soft-deleted units — the recycle bin view, not a superset of the live list. */
  deletedOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

/**
 * Bulk generation from a first and last unit number: "A-501" to "A-512" fills in everything
 * between. Prefix and suffix are taken from `startUnit` and must match `endUnit`, and the
 * numeric width is preserved so "A-005" counts up to "A-050" without losing its padding.
 */
export const bulkCreateSchema = z.object({
  project: objectId,
  startUnit: z.string().trim().min(1).max(30),
  endUnit: z.string().trim().min(1).max(30),
  /** Count by more than one — used where alternate numbers belong to another block. */
  step: z.number().int().min(1).max(50).default(1),
  /** Numbers to leave out entirely, e.g. 13 or anything containing 4. */
  skipNumbers: z.array(z.number().int().nonnegative()).max(100).default([]),
  /**
   * Read the floor off the unit number: with `unitDigits: 2`, "A-1204" is floor 12.
   * Off by default because plot and villa numbering carries no floor at all.
   */
  deriveFloor: z.boolean().default(false),
  unitDigits: z.number().int().min(1).max(3).default(2),
  ...unitAttributes,
  status: vocabKey.optional(),
});

export const bulkPreviewSchema = bulkCreateSchema;

/* ------------------------------------------------------- tower floor plans */

/**
 * One row of a floor's mix: "five 1BHK of 650 sqft at 45-48 lakh". Every attribute a unit
 * can carry is per-row, which is the whole point — a floor is rarely one kind of flat.
 */
export const mixEntrySchema = z.object({
  count: z.number().int().min(1).max(60),
  propertyType: z.enum(PROPERTY_TYPES),
  category: z.enum(["residential", "commercial"]).optional(),
  bedrooms: z.number().int().min(0).max(20).optional(),
  bathrooms: z.number().int().min(0).max(20).optional(),
  balconies: z.number().int().min(0).max(20).optional(),
  carpetArea: z.number().nonnegative().optional(),
  builtUpArea: z.number().nonnegative().optional(),
  superBuiltUpArea: z.number().nonnegative().optional(),
  facing: z.enum(FACINGS).optional(),
  basePrice: z.number().nonnegative().optional(),
  priceRange: priceRangeSchema.optional(),
  /**
   * Servant room, puja room, study — `unit_feature` vocabulary keys, validated against the
   * org's own list by the service. Capped well above the seeded 16 so an org that words its
   * own list at length is not cut off, and low enough that nobody pastes an essay in.
   */
  features: z.array(vocabKey).max(40).optional(),
  /** Shown in the preview so a row is recognisable before its units exist. */
  label: z.string().trim().max(40).optional(),
});

export const floorPlanSchema = z.object({
  project: objectId,
  /** Required: this lays out a tower. Plots and villas use the first-to-last range tool. */
  tower: objectId,
  floors: z
    .object({
      from: z.number().int().min(-5).max(200),
      to: z.number().int().min(-5).max(200),
      /** Floors to leave out entirely — 13 in most Indian towers. */
      skip: z.array(z.number().int().min(-5).max(200)).max(50).default([]),
    })
    .refine((v) => v.to >= v.from, {
      message: "The last floor must be the same as or above the first",
      path: ["to"],
    }),
  numbering: z
    .object({
      prefix: z.string().trim().max(10).default(""),
      suffix: z.string().trim().max(10).default(""),
      unitDigits: z.number().int().min(1).max(3).default(2),
      startAt: z.number().int().min(0).max(99).default(1),
      skipPositions: z.array(z.number().int().min(0).max(99)).max(50).default([]),
      /** Floor number -> what appears in the door number, e.g. { "0": "G" }. */
      floorLabels: z.record(z.string().trim().min(1).max(4)).default({}),
    })
    .default({}),
  mix: z.array(mixEntrySchema).min(1, "Add at least one unit type").max(20),
  status: vocabKey.optional(),
  /** Keep the mix on the tower so more floors can be added later without re-typing it. */
  saveToTower: z.boolean().default(true),
});
