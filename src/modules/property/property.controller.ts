import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as propertyService from "./property.service";
import {
  bulkCreateSchema,
  changeStatusSchema,
  floorPlanSchema,
  createPropertySchema,
  listPropertiesQuerySchema,
  softDeleteSchema,
  updatePropertySchema,
} from "./property.validation";

export const listProperties = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listPropertiesQuerySchema.parse(req.query);
  const { properties, meta } = await propertyService.listProperties(req.orgId!, query);
  res.json({ properties, meta });
});

export const inventorySummary = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const projectId = typeof req.query.project === "string" ? req.query.project : undefined;
  res.json(await propertyService.inventorySummary(req.orgId!, projectId));
});

export const getPropertyById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ property: await propertyService.getPropertyById(req.orgId!, req.params.id) });
});

export const listActivity = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ activities: await propertyService.listActivity(req.orgId!, req.params.id) });
});

export const createProperty = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createPropertySchema.parse(req.body);
  res.status(201).json({ property: await propertyService.createProperty(req.orgId!, req.auth!.userId, body) });
});

export const updateProperty = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updatePropertySchema.parse(req.body);
  res.json({ property: await propertyService.updateProperty(req.orgId!, req.auth!.userId, req.params.id, body) });
});

export const changeStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = changeStatusSchema.parse(req.body);
  res.json({ property: await propertyService.changeStatus(req.orgId!, req.auth!.userId, req.params.id, body) });
});

export const deleteProperty = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = softDeleteSchema.parse(req.body);
  await propertyService.softDeleteProperty(req.orgId!, req.auth!.userId, req.params.id, body);
  res.json({ message: "Unit moved to the recycle bin" });
});

export const restoreProperty = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ property: await propertyService.restoreProperty(req.orgId!, req.auth!.userId, req.params.id) });
});

export const previewBulk = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = bulkCreateSchema.parse(req.body);
  res.json(await propertyService.bulkPreview(req.orgId!, body));
});

export const createBulk = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = bulkCreateSchema.parse(req.body);
  res.status(201).json(await propertyService.bulkCreate(req.orgId!, req.auth!.userId, body));
});

/* ------------------------------------------------------- tower floor plans */

export const previewFloorPlan = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = floorPlanSchema.parse(req.body);
  res.json(await propertyService.floorPlanPreview(req.orgId!, body));
});

export const createFloorPlan = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = floorPlanSchema.parse(req.body);
  res.status(201).json(await propertyService.floorPlanCreate(req.orgId!, req.auth!.userId, body));
});
