import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as organizationService from "./organization.service";
import {
  createOrganizationSchema,
  listOrganizationsQuerySchema,
  updateAccessSchema,
  updateOrganizationSchema,
} from "./organization.validation";

export const listOrganizations = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listOrganizationsQuerySchema.parse(req.query);
  res.json({ organizations: await organizationService.listOrganizations(query) });
});

export const getPlatformStats = asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  res.json(await organizationService.getPlatformStats());
});

export const getOrganizationById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ organization: await organizationService.getOrganizationById(req.params.id) });
});

export const createOrganization = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createOrganizationSchema.parse(req.body);
  res.status(201).json({ organization: await organizationService.createOrganization(body) });
});

export const updateOrganization = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateOrganizationSchema.parse(req.body);
  res.json({ organization: await organizationService.updateOrganization(req.params.id, body) });
});

export const updateAccess = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateAccessSchema.parse(req.body);
  res.json({
    organization: await organizationService.updateAccess(req.params.id, req.auth!.userId, body),
  });
});

export const deactivateOrganization = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({
    organization: await organizationService.deactivateOrganization(req.params.id, req.auth!.userId),
  });
});
