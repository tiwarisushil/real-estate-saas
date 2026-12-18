import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import {
  getInventoryOverview,
  getLeadFunnel,
  getMyLayout,
  getMyWork,
  getRecentActivities,
  getStats,
  getTeamPerformance,
  listLayouts,
  resetLayout,
  saveLayout,
} from "./dashboard.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

const canViewDashboard = requirePermission("dashboard", "view");

router.get("/stats", canViewDashboard, getStats);
router.get("/lead-funnel", canViewDashboard, getLeadFunnel);
router.get("/my-work", canViewDashboard, getMyWork);
router.get("/recent-activities", canViewDashboard, getRecentActivities);
router.get("/inventory-overview", requirePermission("properties", "read"), getInventoryOverview);
router.get("/team-performance", requirePermission("reports", "view_team_report"), getTeamPerformance);

// Reading your own home layout needs nothing beyond dashboard access; changing what the
// organization sees is a settings-level action.
router.get("/layout", canViewDashboard, getMyLayout);
router.get("/layouts", requirePermission("settings", "update"), listLayouts);
router.put("/layouts", requirePermission("settings", "update"), saveLayout);
router.delete("/layouts", requirePermission("settings", "update"), resetLayout);

export default router;
