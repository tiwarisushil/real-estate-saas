import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as integrationService from "./integration.service";
import * as metaService from "./meta.service";
import { replayEvent } from "./integration.ingest";
import {
  listEventsQuerySchema,
  metaAppSchema,
  metaImportSchema,
  metaPageSchema,
  providerParamSchema,
  upsertIntegrationSchema,
} from "./integration.validation";

export const listIntegrations = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ integrations: await integrationService.listIntegrations(req.orgId!) });
});

export const describeProviders = asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  res.json({ providers: integrationService.describeProviders() });
});

export const upsertIntegration = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { provider } = providerParamSchema.parse(req.params);
  const body = upsertIntegrationSchema.parse(req.body);
  const integration = await integrationService.upsertIntegration(req.orgId!, req.auth!.userId, provider, {
    ...body,
    defaults: body.defaults
      ? {
          project: body.defaults.project || null,
          assignedTo: body.defaults.assignedTo || null,
          priority: body.defaults.priority,
        }
      : undefined,
  });
  res.json({ integration });
});

export const regenerateToken = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { provider } = providerParamSchema.parse(req.params);
  res.json({ integration: await integrationService.regenerateToken(req.orgId!, provider) });
});

export const deleteIntegration = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { provider } = providerParamSchema.parse(req.params);
  await integrationService.deleteIntegration(req.orgId!, provider);
  res.json({ message: "Integration disconnected" });
});

export const testIntegration = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { provider } = providerParamSchema.parse(req.params);
  res.json(await integrationService.testIntegration(req.orgId!, provider));
});

export const listEvents = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listEventsQuerySchema.parse(req.query);
  res.json({ events: await integrationService.listEvents(req.orgId!, query.provider, query.limit) });
});

export const retryEvent = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json(await replayEvent(req.orgId!, req.params.id));
});

// ------------------------------------------------------------------ Meta

export const metaStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  // The probe costs two Graph calls, so a caller that only needs the stored state can skip it.
  const probe = req.query.probe !== "false";
  res.json({ meta: await metaService.getStatus(req.orgId!, { probe }) });
});

export const saveMetaApp = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = metaAppSchema.parse(req.body);
  res.json({
    meta: await metaService.saveApp(req.orgId!, req.auth!.userId, {
      appId: body.appId,
      appSecret: body.appSecret || undefined,
    }),
  });
});

/**
 * Hands back the Facebook URL rather than redirecting. The browser has to make this a top-level
 * navigation itself — an XHR that followed a redirect to facebook.com would be blocked by CORS,
 * and the user would never see the consent screen.
 */
export const startMetaConnect = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ url: await metaService.buildAuthUrl(req.orgId!, req.auth!.userId) });
});

export const listMetaPages = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ pages: await metaService.listPages(req.orgId!) });
});

export const selectMetaPage = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const { pageId } = metaPageSchema.parse(req.body);
  res.json({ meta: await metaService.selectPage(req.orgId!, pageId) });
});

export const importMetaLeads = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = metaImportSchema.parse(req.body);
  res.json(await metaService.importHistory(req.orgId!, body));
});

/** Registers our callback URL on their app, replacing the paste-two-strings-in-the-dashboard step. */
export const registerMetaWebhook = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ meta: await metaService.registerWebhook(req.orgId!) });
});

export const disconnectMeta = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await metaService.disconnect(req.orgId!);
  res.json({ message: "Facebook disconnected" });
});
