import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as customFieldService from "./customField.service";
import {
  createCustomFieldSchema,
  entityQuerySchema,
  reorderCustomFieldsSchema,
  updateCustomFieldSchema,
} from "./customField.validation";

export const listFields = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { entity } = entityQuerySchema.parse(req.query);
  res.json({ fields: await customFieldService.listFields(req.orgId!, entity) });
});

export const createField = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createCustomFieldSchema.parse(req.body);
  const field = await customFieldService.createField(req.orgId!, body);
  res.status(201).json({ field });
});

export const updateField = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateCustomFieldSchema.parse(req.body);
  const field = await customFieldService.updateField(req.orgId!, req.params.id, body);
  res.json({ field });
});

export const reorderFields = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = reorderCustomFieldsSchema.parse(req.body);
  res.json({ fields: await customFieldService.reorderFields(req.orgId!, body) });
});

export const deleteField = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json(await customFieldService.deleteField(req.orgId!, req.params.id));
});
