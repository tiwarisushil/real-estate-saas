import { Response } from "express";
import { Types } from "mongoose";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import { getRolePermissions } from "../../middleware/permission";
import * as siteVisitService from "./siteVisit.service";
import { uploadedFiles } from "../../middleware/upload";
import {
  createSiteVisitSchema,
  listSiteVisitsQuerySchema,
  removePhotoSchema,
  transitionSchema,
  updateSiteVisitSchema,
} from "./siteVisit.validation";

/**
 * Row-level scope for visits, mirroring `resolveLeadScope`. A role whose site_visits:read
 * carries `ownOnly` sees only the visits it is hosting — the same rule the lead list uses,
 * applied to the field that means "whose visit this is".
 */
async function resolveVisitScope(req: AuthenticatedRequest): Promise<Record<string, unknown>> {
  if (!req.auth || req.auth.isSuperAdmin) return {};
  const permissions = await getRolePermissions(req.auth.roleId);
  const read = permissions.find((p) => p.module === "site_visits" && p.action === "read");
  if (read?.conditions?.ownOnly) {
    return { assignedTo: new Types.ObjectId(req.auth.userId) };
  }
  return {};
}

export const listSiteVisits = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listSiteVisitsQuerySchema.parse(req.query);
  const scope = await resolveVisitScope(req);
  res.json(await siteVisitService.listSiteVisits(req.orgId!, query, scope));
});

export const visitSummary = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveVisitScope(req);
  res.json(await siteVisitService.visitSummary(req.orgId!, scope));
});

export const getSiteVisitById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveVisitScope(req);
  res.json({ visit: await siteVisitService.getSiteVisitById(req.orgId!, req.params.id, scope) });
});

export const createSiteVisit = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createSiteVisitSchema.parse(req.body);
  res.status(201).json({ visit: await siteVisitService.createSiteVisit(req.orgId!, req.auth!.userId, body) });
});

export const updateSiteVisit = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateSiteVisitSchema.parse(req.body);
  const scope = await resolveVisitScope(req);
  res.json({ visit: await siteVisitService.updateSiteVisit(req.orgId!, req.params.id, body, scope) });
});

export const transition = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = transitionSchema.parse(req.body);
  const scope = await resolveVisitScope(req);
  res.json({ visit: await siteVisitService.transition(req.orgId!, req.auth!.userId, req.params.id, body, scope) });
});

/* ------------------------------------------------------------------ photos */

export const addVisitPhotos = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveVisitScope(req);
  const visit = await siteVisitService.addPhotos(req.orgId!, req.params.id, uploadedFiles(req), scope);
  res.status(201).json({ visit });
});

export const removeVisitPhoto = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = removePhotoSchema.parse(req.body);
  const scope = await resolveVisitScope(req);
  const visit = await siteVisitService.removePhoto(req.orgId!, req.params.id, body.url, scope);
  res.json({ visit });
});
