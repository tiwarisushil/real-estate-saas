import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import { resolveLeadScope } from "../../middleware/permission";
import * as reportService from "./report.service";
import * as teamService from "./team.service";
import * as projectReportService from "./project.service";
import {
  leadReportQuerySchema,
  projectReportQuerySchema,
  teamReportQuerySchema,
} from "./report.validation";

export const leadReport = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = leadReportQuerySchema.parse(req.query);
  // Same row-level scoping as the lists: a sales exec's report is their own leads.
  const scope = await resolveLeadScope(req);
  res.json({ report: await reportService.leadReport(req.orgId!, query, scope) });
});

/**
 * Whole-team performance, so no row-level scoping: this endpoint exists to look across
 * people, and it is gated on reports:view_team_report rather than narrowed per caller.
 */
export const teamReport = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = teamReportQuerySchema.parse(req.query);
  res.json({ report: await teamService.teamReport(req.orgId!, query) });
});


/**
 * How each project is selling, and every unit booked in the window.
 *
 * No row-level scoping, for the same reason the team report has none: inventory has no
 * owner to scope by, and the question is what the company sold. `reports:view_sales_report`
 * is the gate, and only Org Admin and Sales Head hold it out of the box.
 */
export const projectReport = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = projectReportQuerySchema.parse(req.query);
  res.json({ report: await projectReportService.projectReport(req.orgId!, query) });
});
