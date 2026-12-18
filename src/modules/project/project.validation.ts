import { z } from "zod";
import { DOCUMENT_CATEGORIES } from "../../models/Project";
import { objectId, optionalDate, optionalId, optionalNumber, optionalText, optionalUrl } from "../../utils/validators";

export { objectId };

/** Project type and status are per-org `Vocabulary` keys — the service validates them. */
const vocabKey = z.string().trim().min(1).max(60);

/*
 * Every optional field here accepts `null` as well as absent, because that is what the edit
 * form sends for one that has been cleared: antd hands back `null` from an emptied Input,
 * InputNumber or DatePicker, and rejecting it meant a project could be given a description
 * but never have it taken away — the save just failed with a validation error naming a field
 * the user had deliberately emptied. Absent still means "leave this alone"; `null` means
 * "clear it".
 */
export const createProjectSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: optionalText(2000),
  /** At least one, capped so the picker stays a choice rather than a checklist of everything. */
  projectTypes: z.array(vocabKey).min(1, "Pick at least one project type").max(6),
  address: optionalText(240),
  city: optionalText(60),
  state: optionalText(60),
  pincode: optionalText(12),
  reraNumber: optionalText(40),
  totalArea: optionalNumber({ min: 0 }),
  priceRange: z
    .object({ min: optionalNumber({ min: 0 }), max: optionalNumber({ min: 0 }) })
    .nullish()
    .transform((v) => v ?? undefined),
  amenities: z.array(z.string().trim().max(60)).max(100).optional(),
  /** Named blocks/phases. Towers and units reference these by name. */
  blocks: z.array(z.string().trim().min(1).max(60)).max(60).optional(),
  brochureUrl: optionalUrl(),
  images: z.array(z.object({ url: z.string().trim().min(1), title: z.string().trim().max(120).optional() })).optional(),
  status: vocabKey.optional(),
  launchDate: optionalDate(),
  completionDate: optionalDate(),
  manager: optionalId,
});

export const updateProjectSchema = createProjectSchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const listProjectsQuerySchema = z.object({
  search: z.string().optional(),
  status: vocabKey.optional(),
  /** Matches projects carrying this type among their types. */
  projectType: vocabKey.optional(),
  city: z.string().optional(),
  /** Show *only* archived projects — the archive view, not a superset of the live list. */
  archivedOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

/** Archiving a project hides a whole portfolio item, so it has to say why. */
export const archiveProjectSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason for archiving this project").max(500),
});

export const createTowerSchema = z.object({
  name: z.string().trim().min(1).max(60),
  /** Optional block/phase. Must be one of the project's configured blocks when set. */
  block: z.string().trim().max(60).nullish(),
  totalFloors: z.number().int().min(1).max(200),
  unitsPerFloor: z.number().int().min(1).max(40).optional(),
  status: z.enum(["upcoming", "under_construction", "completed"]).optional(),
});

export const updateTowerSchema = createTowerSchema.partial();

/** Metadata that rides along with a multipart document upload. */
export const documentUploadSchema = z.object({
  category: z.enum(DOCUMENT_CATEGORIES).default("other"),
  /** Optional friendly name; falls back to the original filename per file. */
  name: z.string().trim().max(120).optional(),
});

/** A title given at upload time. Only meaningful for a single file — a batch keeps its own names. */
export const imageUploadSchema = z.object({
  title: z.string().trim().max(120).optional(),
});

/** Renaming after the fact. An empty string clears the title back to the filename. */
export const setImageTitleSchema = z.object({
  url: z.string().trim().min(1),
  title: z.string().trim().max(120),
});

export const renameDocumentSchema = z.object({
  name: z.string().trim().min(1, "Give the file a name").max(120),
});

export const reorderImagesSchema = z.object({
  images: z.array(z.string().trim().min(1)).max(60),
});

export const removeImageSchema = z.object({
  url: z.string().trim().min(1),
});
