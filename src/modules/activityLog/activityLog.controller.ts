import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as activityLogService from "./activityLog.service";
import { listActivityQuerySchema } from "./activityLog.validation";

export const listActivity = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listActivityQuerySchema.parse(req.query);
  res.json(await activityLogService.listActivity(req.orgId!, query));
});
