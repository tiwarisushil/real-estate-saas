import { z } from "zod";
import { VOCABULARY_KINDS } from "../../models/Vocabulary";

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Colour must be a 6-digit hex value like #2563eb");

export const kindQuerySchema = z.object({
  kind: z.enum(VOCABULARY_KINDS),
});

export const createVocabularySchema = z.object({
  kind: z.enum(VOCABULARY_KINDS),
  label: z.string().trim().min(1).max(40),
  color: hexColor.optional(),
  /** Meaningful for property_status only; ignored elsewhere. */
  requiresBuyer: z.boolean().optional(),
  requiresContact: z.boolean().optional(),
});

export const updateVocabularySchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  color: hexColor.optional(),
  isActive: z.boolean().optional(),
  requiresBuyer: z.boolean().optional(),
  requiresContact: z.boolean().optional(),
});

export const reorderVocabularySchema = z.object({
  kind: z.enum(VOCABULARY_KINDS),
  ids: z.array(z.string()).min(1),
});

/** Records pointing at a deleted entry have to land somewhere; the caller picks where. */
export const deleteVocabularySchema = z.object({
  reassignTo: z.string().min(1),
});
