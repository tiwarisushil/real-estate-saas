import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import {
  deleteIntegration,
  describeProviders,
  disconnectMeta,
  importMetaLeads,
  listEvents,
  listIntegrations,
  listMetaPages,
  metaStatus,
  regenerateToken,
  registerMetaWebhook,
  retryEvent,
  saveMetaApp,
  selectMetaPage,
  startMetaConnect,
  testIntegration,
  upsertIntegration,
} from "./integration.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("integrations", "read"), listIntegrations);
router.get("/providers", requirePermission("integrations", "read"), describeProviders);
router.get("/events", requirePermission("integrations", "read"), listEvents);
router.post("/events/:id/retry", requirePermission("integrations", "update"), retryEvent);

/*
 * Meta's own flow. These sit above the generic /:provider routes so "meta" is never swallowed
 * by the provider parameter, and each org drives it with the Facebook app they registered
 * themselves.
 */
router.get("/meta/status", requirePermission("integrations", "read"), metaStatus);
router.put("/meta/app", requirePermission("integrations", "update"), saveMetaApp);
router.post("/meta/connect", requirePermission("integrations", "update"), startMetaConnect);
router.get("/meta/pages", requirePermission("integrations", "update"), listMetaPages);
router.post("/meta/page", requirePermission("integrations", "update"), selectMetaPage);
router.post("/meta/webhook", requirePermission("integrations", "update"), registerMetaWebhook);
router.post("/meta/import", requirePermission("integrations", "update"), importMetaLeads);
router.delete("/meta/connection", requirePermission("integrations", "update"), disconnectMeta);

router.put("/:provider", requirePermission("integrations", "update"), upsertIntegration);
router.delete("/:provider", requirePermission("integrations", "update"), deleteIntegration);
router.post("/:provider/test", requirePermission("integrations", "test"), testIntegration);
router.post("/:provider/regenerate-token", requirePermission("integrations", "update"), regenerateToken);

export default router;
