import { Router } from "express";
import authRoutes from "../modules/auth/auth.routes";
import activityLogRoutes from "../modules/activityLog/activityLog.routes";
import brandingRoutes from "../modules/organization/branding.routes";
import orgSettingsRoutes from "../modules/organization/orgSettings.routes";
import savedViewRoutes from "../modules/savedView/savedView.routes";
import customFieldRoutes from "../modules/customField/customField.routes";
import customerRoutes from "../modules/customer/customer.routes";
import dashboardRoutes from "../modules/dashboard/dashboard.routes";
import expenseRoutes from "../modules/expense/expense.routes";
import leadRoutes from "../modules/lead/lead.routes";
import leadStatusRoutes from "../modules/leadStatus/leadStatus.routes";
import integrationRoutes from "../modules/integration/integration.routes";
import oauthRoutes from "../modules/integration/oauth.routes";
import webhookRoutes from "../modules/integration/webhook.routes";
import notificationRoutes from "../modules/notification/notification.routes";
import organizationRoutes from "../modules/organization/organization.routes";
import projectRoutes from "../modules/project/project.routes";
import propertyRoutes from "../modules/property/property.routes";
import reportRoutes from "../modules/report/report.routes";
import roleRoutes from "../modules/role/role.routes";
import siteVisitRoutes from "../modules/siteVisit/siteVisit.routes";
import userRoutes from "../modules/user/user.routes";
import vocabularyRoutes from "../modules/vocabulary/vocabulary.routes";

const router = Router();

// Public, token-authenticated inbound webhooks — must sit before anything expecting a session.
router.use("/webhooks", webhookRoutes);
// OAuth returns. Public for the same reason: the browser arrives from the provider, not from us.
router.use("/oauth", oauthRoutes);

router.use("/auth", authRoutes);
router.use("/activity-logs", activityLogRoutes);
router.use("/branding", brandingRoutes);
router.use("/custom-fields", customFieldRoutes);
router.use("/customers", customerRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/expenses", expenseRoutes);
router.use("/integrations", integrationRoutes);
router.use("/leads", leadRoutes);
router.use("/lead-statuses", leadStatusRoutes);
router.use("/notifications", notificationRoutes);
router.use("/organizations", organizationRoutes);
router.use("/projects", projectRoutes);
router.use("/properties", propertyRoutes);
router.use("/reports", reportRoutes);
router.use("/roles", roleRoutes);
router.use("/site-visits", siteVisitRoutes);
router.use("/users", userRoutes);
router.use("/org-settings", orgSettingsRoutes);
router.use("/saved-views", savedViewRoutes);
router.use("/vocabularies", vocabularyRoutes);

export default router;
