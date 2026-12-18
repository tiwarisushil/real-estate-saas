import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as vocabularyService from "./vocabulary.service";
import {
  createVocabularySchema,
  deleteVocabularySchema,
  kindQuerySchema,
  reorderVocabularySchema,
  updateVocabularySchema,
} from "./vocabulary.validation";

export const listVocabulary = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { kind } = kindQuerySchema.parse(req.query);
  const [entries, counts] = await Promise.all([
    vocabularyService.listVocabulary(req.orgId!, kind),
    vocabularyService.usage(req.orgId!, kind),
  ]);
  res.json({ entries: entries.map((e) => ({ ...e, usageCount: counts[e.key] ?? 0 })) });
});

export const createEntry = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createVocabularySchema.parse(req.body);
  const entry = await vocabularyService.createEntry(req.orgId!, body);
  res.status(201).json({ entry });
});

export const updateEntry = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateVocabularySchema.parse(req.body);
  const entry = await vocabularyService.updateEntry(req.orgId!, req.params.id, body);
  res.json({ entry });
});

export const reorderEntries = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = reorderVocabularySchema.parse(req.body);
  const entries = await vocabularyService.reorderEntries(req.orgId!, body);
  res.json({ entries });
});

export const deleteEntry = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = deleteVocabularySchema.parse(req.body);
  res.json(await vocabularyService.deleteEntry(req.orgId!, req.params.id, body));
});
