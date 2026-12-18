import crypto from "crypto";
import { Request, Response, Router } from "express";
import { Integration, IntegrationDocument, IntegrationProvider } from "../../models/Integration";
import { decryptJson, safeCompare } from "../../utils/crypto";
import { asyncHandler } from "../../utils/asyncHandler";
import { ingestLead, recordFailure } from "./integration.ingest";
import * as metaClient from "./meta.client";

/**
 * Public, unauthenticated endpoints — the only thing proving identity is the unguessable
 * per-integration token in the URL, plus a provider signature where the platform offers one.
 * Nothing here may leak whether a token exists: unknown tokens and wrong signatures both 404/401
 * with a flat message.
 */
const router = Router();

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

async function findByToken(
  provider: IntegrationProvider,
  token: string
): Promise<IntegrationDocument | null> {
  // Token is looked up per provider so a token can't be replayed against another adapter.
  const candidates = await Integration.find({ provider }).select("+credentials");
  return candidates.find((doc) => safeCompare(doc.webhookToken, token)) ?? null;
}

function credentialsOf(integration: IntegrationDocument): Record<string, string> {
  if (!integration.credentials) return {};
  try {
    return decryptJson<Record<string, string>>(integration.credentials);
  } catch {
    return {};
  }
}

function clientIp(req: Request): string | undefined {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string") return forwarded.split(",")[0].trim();
  return req.socket.remoteAddress ?? undefined;
}

/** An inactive integration should stop accepting traffic without deleting its config. */
function isAcceptingLeads(integration: IntegrationDocument): boolean {
  return integration.isActive === true;
}

// ---------------------------------------------------------------- Meta Lead Ads

/*
 * Each organization runs their own Meta app, so each gets their own webhook URL carrying their
 * own token, and the signature is checked against their own app secret. Nothing here is shared
 * between tenants — a leaked token or a rotated secret affects exactly one organization.
 */

/** Meta's subscription handshake: echo hub.challenge when the verify token matches. */
router.get(
  "/meta/:token",
  asyncHandler(async (req: Request, res: Response) => {
    const integration = await findByToken("meta", req.params.token);
    if (!integration) {
      res.sendStatus(404);
      return;
    }

    const { verifyToken } = credentialsOf(integration);
    const mode = req.query["hub.mode"];
    const challenge = req.query["hub.challenge"];
    const sentToken = req.query["hub.verify_token"];

    if (mode === "subscribe" && typeof sentToken === "string" && verifyToken && safeCompare(sentToken, verifyToken)) {
      res.status(200).send(String(challenge ?? ""));
      return;
    }

    res.sendStatus(403);
  })
);

router.post(
  "/meta/:token",
  asyncHandler(async (req: RawBodyRequest, res: Response) => {
    const integration = await findByToken("meta", req.params.token);
    if (!integration) {
      res.sendStatus(404);
      return;
    }

    const { appSecret, pageAccessToken } = credentialsOf(integration);
    const signature = req.header("x-hub-signature-256");

    // Signature is mandatory — an unsigned POST to a known URL must not create leads.
    if (!appSecret || !signature || !req.rawBody) {
      res.status(401).json({ message: "Invalid signature" });
      return;
    }

    const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(req.rawBody).digest("hex")}`;
    if (!safeCompare(signature, expected)) {
      res.status(401).json({ message: "Invalid signature" });
      return;
    }

    // Meta retries anything that isn't a fast 200, so acknowledge before doing the slow work.
    res.sendStatus(200);

    if (!isAcceptingLeads(integration)) return;

    const body = req.body as {
      entry?: Array<{ changes?: Array<{ value?: { leadgen_id?: string; form_id?: string } }> }>;
    };

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const leadgenId = change.value?.leadgen_id;
        if (!leadgenId || !pageAccessToken) continue;

        try {
          const detail = await metaClient.fetchLead(leadgenId, pageAccessToken);
          await ingestLead(integration, metaClient.flattenLead(detail), {
            ip: clientIp(req),
            sourceDetail: metaClient.describeOrigin(detail),
            externalId: detail.id,
          });
        } catch (err) {
          // Log the true cause (bad/expired token, revoked permission) rather than letting
          // an empty payload fall through the mapper and report a misleading error.
          await recordFailure(
            integration,
            { leadgen_id: leadgenId },
            err instanceof Error ? err.message : String(err),
            clientIp(req)
          );
        }
      }
    }
  })
);

// ---------------------------------------------------------------- Google Ads Lead Forms

router.post(
  "/google/:token",
  asyncHandler(async (req: Request, res: Response) => {
    const integration = await findByToken("google", req.params.token);
    if (!integration) {
      res.sendStatus(404);
      return;
    }

    const body = req.body as {
      google_key?: string;
      lead_id?: string;
      campaign_id?: string;
      form_id?: string;
      is_test?: boolean;
      user_column_data?: Array<{ column_id: string; string_value: string }>;
    };

    const { googleKey } = credentialsOf(integration);
    if (!googleKey || !body.google_key || !safeCompare(body.google_key, googleKey)) {
      res.status(401).json({ message: "Invalid key" });
      return;
    }

    if (!isAcceptingLeads(integration)) {
      res.sendStatus(200);
      return;
    }

    // user_column_data is [{column_id, string_value}] — flatten to column_id keys.
    const flat: Record<string, string> = {};
    for (const column of body.user_column_data ?? []) {
      flat[column.column_id] = column.string_value;
    }

    await ingestLead(integration, flat, {
      ip: clientIp(req),
      sourceDetail: body.campaign_id ? `Campaign ${body.campaign_id}` : body.form_id,
    });

    res.sendStatus(200);
  })
);

// ---------------------------------------------------------------- Portals & generic

const PORTAL_PROVIDERS: IntegrationProvider[] = ["99acres", "magicbricks", "housing", "nobroker"];

router.post(
  "/portal/:provider/:token",
  asyncHandler(async (req: Request, res: Response) => {
    const provider = req.params.provider as IntegrationProvider;
    if (!PORTAL_PROVIDERS.includes(provider)) {
      res.sendStatus(404);
      return;
    }

    const integration = await findByToken(provider, req.params.token);
    if (!integration) {
      res.sendStatus(404);
      return;
    }

    // Portals rarely sign payloads; an optional shared secret is enforced only when configured.
    const { sharedSecret } = credentialsOf(integration);
    if (sharedSecret) {
      const sent = req.header("x-portal-secret");
      if (!sent || !safeCompare(sent, sharedSecret)) {
        res.status(401).json({ message: "Invalid secret" });
        return;
      }
    }

    if (!isAcceptingLeads(integration)) {
      res.sendStatus(200);
      return;
    }

    const result = await ingestLead(integration, req.body, { ip: clientIp(req) });
    res.status(result.status === "failed" ? 422 : 200).json(result);
  })
);

router.post(
  "/generic/:token",
  asyncHandler(async (req: Request, res: Response) => {
    const integration = await findByToken("generic", req.params.token);
    if (!integration) {
      res.sendStatus(404);
      return;
    }

    const { sharedSecret } = credentialsOf(integration);
    if (sharedSecret) {
      const sent = req.header("x-webhook-secret");
      if (!sent || !safeCompare(sent, sharedSecret)) {
        res.status(401).json({ message: "Invalid secret" });
        return;
      }
    }

    if (!isAcceptingLeads(integration)) {
      res.sendStatus(200);
      return;
    }

    const result = await ingestLead(integration, req.body, { ip: clientIp(req) });
    res.status(result.status === "failed" ? 422 : 200).json(result);
  })
);

export default router;
