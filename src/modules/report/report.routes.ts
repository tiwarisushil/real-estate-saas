import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { leadReport, projectReport, teamReport } from "./report.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/leads", requirePermission("reports", "view_lead_report"), leadReport);
router.get("/team", requirePermission("reports", "view_team_report"), teamReport);
router.get("/projects", requirePermission("reports", "view_sales_report"), projectReport);

export default router;
