import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import { resolveLeadScope } from "../../middleware/permission";
import * as dashboardService from "./dashboard.service";
import * as layoutService from "./layout.service";

export const getStats = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveLeadScope(req);
  res.json(await dashboardService.getStats(req.orgId!, scope));
});

export const getLeadFunnel = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveLeadScope(req);
  res.json({ funnel: await dashboardService.getLeadFunnel(req.orgId!, scope) });
});

export const getInventoryOverview = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ inventory: await dashboardService.getInventoryOverview(req.orgId!) });
});

export const getTeamPerformance = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ team: await dashboardService.getTeamPerformance(req.orgId!) });
});

export const getRecentActivities = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ activities: await dashboardService.getRecentActivities(req.orgId!) });
});

export const getMyWork = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json(await dashboardService.getMyWork(req.orgId!, req.auth!.userId));
});

/** The layout that applies to the caller: their role's, else the org's, else null. */
export const getMyLayout = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const layout = await layoutService.resolveLayout(req.orgId!, req.auth!.roleId);
  res.json({ layout });
});

export const listLayouts = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ layouts: await layoutService.listLayouts(req.orgId!) });
});

export const saveLayout = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = layoutService.saveLayoutSchema.parse(req.body);
  const layout = await layoutService.saveLayout(req.orgId!, req.auth!.userId, body);
  res.json({ layout });
});

export const resetLayout = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = layoutService.layoutQuerySchema.parse(req.query);
  await layoutService.resetLayout(req.orgId!, query.role ?? null);
  res.json({ message: "Layout reset" });
});
