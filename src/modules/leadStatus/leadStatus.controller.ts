import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as statusService from "./leadStatus.service";
import {
  createLeadStatusSchema,
  deleteLeadStatusSchema,
  reorderLeadStatusesSchema,
  updateLeadStatusSchema,
} from "./leadStatus.validation";

export const listStatuses = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const [statuses, usage] = await Promise.all([
    statusService.listStatuses(req.orgId!),
    statusService.statusUsage(req.orgId!),
  ]);
  res.json({ statuses: statuses.map((s) => ({ ...s, leadCount: usage[s.key] ?? 0 })) });
});

export const createStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createLeadStatusSchema.parse(req.body);
  const status = await statusService.createStatus(req.orgId!, body);
  res.status(201).json({ status });
});

export const updateStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateLeadStatusSchema.parse(req.body);
  const status = await statusService.updateStatus(req.orgId!, req.params.id, body);
  res.json({ status });
});

export const reorderStatuses = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = reorderLeadStatusesSchema.parse(req.body);
  const statuses = await statusService.reorderStatuses(req.orgId!, body);
  res.json({ statuses });
});

export const deleteStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = deleteLeadStatusSchema.parse(req.body);
  const result = await statusService.deleteStatus(req.orgId!, req.params.id, body);
  res.json(result);
});
