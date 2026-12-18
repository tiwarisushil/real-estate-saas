import crypto from "crypto";
import { Types } from "mongoose";
import { env } from "../../config/env";
import {
  Integration,
  IntegrationConnection,
  IntegrationDocument,
  IntegrationHydrated,
} from "../../models/Integration";
import { ApiError } from "../../utils/ApiError";
import { decryptJson, encryptJson, randomToken, safeCompare } from "../../utils/crypto";
import { ingestLead } from "./integration.ingest";
import * as meta from "./meta.client";
import { specFor } from "./providers";

/**
 * Facebook Login, driven by each organization's own Meta app.
 *
 * Every builder registers their own Facebook app and holds their own relationship with Meta —
 * we never put our app in the middle of their lead data. So the App ID and App Secret are theirs,
 * stored per organization, and this module simply drives the handshake with whichever app the
 * organization configured.
 *
 * The shape of the flow is dictated by one constraint worth stating plainly: the browser leaves
 * our app entirely, and Facebook redirects it back to a URL that carries no cookie, no header
 * and no session. So the only thing tying the returning request to the organization that started
 * it is the `state` parameter — which travels through Facebook, and therefore has to be assumed
 * tamperable. It is signed, scoped to one org and one user, and expires in ten minutes.
 */

const SCOPES = [
  // See which pages the person can act for.
  "pages_show_list",
  // Read the page itself (name, category) for the connected-to display.
  "pages_read_engagement",
  // Required to subscribe our app to the page's leadgen events. Without it a page connects
  // and then silently never delivers anything.
  "pages_manage_metadata",
  // Read the actual answers people typed into the lead form.
  "leads_retrieval",
  // Required to list a page's lead forms at all: /{page-id}/leadgen_forms answers
  // "(#200) Requires pages_manage_ads permission" without it, so the form picker and the
  // historical import are both dead. Meta's lead ads docs pair it with leads_retrieval.
  "pages_manage_ads",
];

const STATE_TTL_MS = 10 * 60 * 1000;

export interface MetaCredentials {
  /** The organization's own Facebook app. */
  appId?: string;
  appSecret?: string;
  /** Generated for them, echoed back during Meta's webhook handshake. */
  verifyToken?: string;
  /** Produced by the OAuth flow. */
  userAccessToken?: string;
  pageAccessToken?: string;
}

/**
 * The one URL every organization pastes into their own app's "Valid OAuth Redirect URIs".
 * It is identical for all of them — which org a callback belongs to is carried in the signed
 * state, not in the path, so nobody has to register a bespoke URL.
 */
export function redirectUri(): string {
  return `${env.publicUrl}/api/v1/oauth/meta/callback`;
}

/** Their app credentials, or a clear instruction about which step they skipped. */
function appOf(doc: IntegrationDocument | IntegrationHydrated): meta.MetaApp {
  const { appId, appSecret } = credentialsOf(doc);
  if (!appId || !appSecret) {
    throw new ApiError(400, "Add your Meta App ID and App Secret before connecting Facebook");
  }
  return { appId, appSecret };
}

// ------------------------------------------------------------------ state

/**
 * `payload.signature`, where the payload carries the org, the user and an expiry. Signed with
 * the platform's own secret so a state minted for one tenant cannot be replayed into another —
 * the org id is inside the signed material, not alongside it.
 */
function signState(orgId: string, userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ o: orgId, u: userId, n: randomToken(8), e: Date.now() + STATE_TTL_MS })
  ).toString("base64url");
  const signature = crypto
    .createHmac("sha256", env.jwtAccessSecret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

function verifyState(state: string): { orgId: string; userId: string } {
  const [payload, signature] = state.split(".");
  if (!payload || !signature) throw new ApiError(400, "Malformed login state");

  const expected = crypto
    .createHmac("sha256", env.jwtAccessSecret)
    .update(payload)
    .digest("base64url");
  if (!safeCompare(signature, expected)) throw new ApiError(400, "Login state failed verification");

  const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
    o: string;
    u: string;
    e: number;
  };
  if (Date.now() > decoded.e) {
    throw new ApiError(400, "The Facebook login took too long — start again from Integrations.");
  }
  return { orgId: decoded.o, userId: decoded.u };
}

// ------------------------------------------------------------------ storage

async function loadOrCreate(orgId: string, userId?: string): Promise<IntegrationHydrated> {
  const existing = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );
  if (existing) return existing as IntegrationHydrated;

  return (await Integration.create({
    organization: orgId,
    provider: "meta",
    webhookToken: randomToken(),
    fieldMapping: { firstName: "full_name", phone: "phone_number", email: "email" },
    createdBy: userId,
  })) as IntegrationHydrated;
}

export function credentialsOf(doc: IntegrationDocument | IntegrationHydrated): MetaCredentials {
  if (!doc.credentials) return {};
  try {
    return decryptJson<MetaCredentials>(doc.credentials);
  } catch {
    return {};
  }
}

function writeCredentials(doc: IntegrationHydrated, patch: MetaCredentials): void {
  doc.credentials = encryptJson({ ...credentialsOf(doc), ...patch });
}

/** Loads the integration and its page token, refusing clearly rather than half-working. */
async function loadConnected(orgId: string): Promise<{
  doc: IntegrationHydrated;
  pageId: string;
  pageAccessToken: string;
}> {
  const doc = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );
  if (!doc) throw new ApiError(404, "Facebook isn't connected yet");

  const { pageAccessToken } = credentialsOf(doc as IntegrationHydrated);
  const pageId = doc.connection?.externalId;
  if (!pageId || !pageAccessToken) {
    throw new ApiError(400, "No Facebook page is selected yet — pick one first");
  }
  return { doc: doc as IntegrationHydrated, pageId, pageAccessToken };
}

/**
 * Marks the connection dead when Meta says the token is gone. Leads stop arriving either way;
 * the point is that the screen says "reconnect" instead of leaving someone to discover it.
 */
async function flagReconnect(doc: IntegrationDocument | IntegrationHydrated, reason: string): Promise<void> {
  await Integration.updateOne(
    { _id: doc._id },
    {
      $set: {
        "connection.needsReconnect": true,
        status: "error",
        lastError: `${reason} — reconnect Facebook to fix it.`,
      },
    }
  );
}

// --------------------------------------------------------------- their app

export interface AppInput {
  appId: string;
  appSecret?: string;
}

/**
 * Stores the organization's own Facebook app credentials.
 *
 * A blank secret means "keep the one already saved" — the UI never receives the stored secret
 * back, so an edit that only changes the App ID must not wipe it. The verify token is generated
 * here rather than asked for: it is an arbitrary shared string, and inventing one is a step that
 * only ever produces a weak value and a support question.
 */
export async function saveApp(orgId: string, userId: string, input: AppInput) {
  const doc = await loadOrCreate(orgId, userId);
  const current = credentialsOf(doc);

  if (!input.appSecret && !current.appSecret) {
    throw new ApiError(400, "App Secret is required the first time you save");
  }

  writeCredentials(doc, {
    appId: input.appId.trim(),
    ...(input.appSecret ? { appSecret: input.appSecret.trim() } : {}),
    verifyToken: current.verifyToken ?? randomToken(16),
  });

  // Changing the app invalidates every token issued by the old one.
  if (current.appId && current.appId !== input.appId.trim()) {
    doc.connection = {
      ...(doc.connection ?? {}),
      externalId: null,
      externalName: null,
      accountId: null,
      accountName: null,
      connectedAt: null,
      expiresAt: null,
      needsReconnect: false,
    } as IntegrationConnection;
    doc.status = "not_configured";
    doc.isActive = false;
    writeCredentials(doc, { userAccessToken: undefined, pageAccessToken: undefined });
  }

  await doc.save();
  return getStatus(orgId, { probe: false });
}

// ------------------------------------------------------------------ connect

/** Step 1 — where to send the browser, using the organization's own app. */
export async function buildAuthUrl(orgId: string, userId: string): Promise<string> {
  const doc = await loadOrCreate(orgId, userId);
  const app = appOf(doc);

  const params = new URLSearchParams({
    client_id: app.appId,
    redirect_uri: redirectUri(),
    state: signState(orgId, userId),
    response_type: "code",
    scope: SCOPES.join(","),
  });

  return `https://www.facebook.com/${env.meta.apiVersion}/dialog/oauth?${params.toString()}`;
}

export interface CallbackResult {
  orgId: string;
  pages: Array<{ id: string; name: string; category?: string; canManageLeads: boolean }>;
  accountName: string;
}

/**
 * Step 2 — the browser comes back with a one-time code. Exchange it, keep the long-lived user
 * token, and hand back the pages so the org can choose which one to listen to.
 *
 * The user token is stored rather than discarded because it is what re-issues page tokens later:
 * without it, adding a second page or repairing a revoked page token would mean a full reconnect.
 */
export async function handleCallback(code: string, state: string): Promise<CallbackResult> {
  const { orgId, userId } = verifyState(state);

  const doc = await loadOrCreate(orgId, userId);
  const app = appOf(doc);

  const short = await meta.exchangeCode(app, code, redirectUri());
  const long = await meta.exchangeForLongLived(app, short.access_token);
  const [profile, info] = await Promise.all([
    meta.fetchProfile(long.access_token),
    meta.debugToken(app, long.access_token).catch(() => null),
  ]);

  writeCredentials(doc, { userAccessToken: long.access_token });

  doc.connection = {
    ...(doc.connection ?? {}),
    accountId: profile.id,
    accountName: profile.name,
    scopes: info?.scopes ?? SCOPES,
    connectedAt: new Date(),
    connectedBy: new Types.ObjectId(userId),
    // Meta reports 0 for a token it treats as non-expiring.
    expiresAt: info?.expires_at ? new Date(info.expires_at * 1000) : null,
    needsReconnect: false,
  } as IntegrationConnection;
  doc.lastError = undefined;
  await doc.save();

  const pages = await resolvePages(app, long.access_token);
  return { orgId, accountName: profile.name, pages };
}

/**
 * Every page this token can act on, from both sources, merged.
 *
 * /me/accounts alone is not enough — it returns an empty list in ordinary cases, including a
 * page owned by a business portfolio. The token's own granular scopes record exactly what was
 * ticked on the consent screen, so those are read first and the page details fetched by id.
 */
async function resolvePages(
  app: meta.MetaApp,
  userAccessToken: string
): Promise<Array<{ id: string; name: string; category?: string; canManageLeads: boolean }>> {
  const [granted, listed] = await Promise.all([
    meta.pagesFromGrant(app, userAccessToken).catch(() => []),
    meta.listPages(userAccessToken).catch(() => []),
  ]);

  const merged = new Map<string, { id: string; name: string; category?: string; canManageLeads: boolean }>();

  for (const page of listed) {
    merged.set(page.id, {
      id: page.id,
      name: page.name,
      category: page.category,
      canManageLeads: true,
    });
  }

  // Anything granted but missing from the listing is fetched by id, which does work.
  await Promise.all(
    granted.map(async (grant) => {
      const existing = merged.get(grant.id);
      if (existing) {
        existing.canManageLeads = grant.canManageLeads;
        return;
      }
      const detail = await meta.fetchPage(grant.id, userAccessToken).catch(() => null);
      merged.set(grant.id, {
        id: grant.id,
        // A page we cannot even read the name of is still worth offering — it is the one they
        // picked, and hiding it would leave the screen empty with no explanation.
        name: detail?.name ?? `Page ${grant.id}`,
        category: detail?.category,
        canManageLeads: grant.canManageLeads,
      });
    })
  );

  return [...merged.values()];
}

/** The pages available to the already-authorised account, for changing page later. */
export async function listPages(orgId: string) {
  const doc = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );
  if (!doc) throw new ApiError(404, "Facebook isn't connected yet");

  const { userAccessToken } = credentialsOf(doc as IntegrationHydrated);
  if (!userAccessToken) throw new ApiError(400, "Reconnect Facebook to choose a page");
  const app = appOf(doc as IntegrationHydrated);

  try {
    const pages = await resolvePages(app, userAccessToken);
    return pages.map((page) => ({ ...page, selected: doc.connection?.externalId === page.id }));
  } catch (err) {
    if (err instanceof meta.MetaApiError && err.needsReconnect) {
      await flagReconnect(doc as IntegrationHydrated, err.message);
    }
    throw new ApiError(400, err instanceof Error ? err.message : "Could not read your pages");
  }
}

/**
 * Step 3 — commit to a page. This is the step that actually turns leads on: it stores the page
 * token and subscribes our app to the page's leadgen field.
 */
export async function selectPage(orgId: string, pageId: string) {
  const doc = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );
  if (!doc) throw new ApiError(404, "Facebook isn't connected yet");

  const { userAccessToken } = credentialsOf(doc as IntegrationHydrated);
  if (!userAccessToken) throw new ApiError(400, "Reconnect Facebook first");
  const app = appOf(doc as IntegrationHydrated);

  const pages = await resolvePages(app, userAccessToken);
  const page = pages.find((p) => p.id === pageId);
  if (!page) throw new ApiError(404, "That page isn't one this Facebook account can manage");

  // One page per organization, and one organization per page: two tenants pointing at the same
  // page would both receive every lead, which is a cross-tenant data leak, not a feature.
  const clash = await Integration.findOne({
    provider: "meta",
    "connection.externalId": pageId,
    organization: { $ne: new Types.ObjectId(orgId) },
  });
  if (clash) {
    throw new ApiError(409, "That Facebook page is already connected to another account on this platform");
  }

  // The page's own token, fetched by id — /me/accounts can't be relied on to carry one.
  const pageAccessToken = await meta
    .fetchPageToken(pageId, userAccessToken)
    .catch((err: unknown) => {
      throw new ApiError(400, err instanceof Error ? err.message : "Could not get a page token");
    });

  try {
    await meta.subscribePage(pageId, pageAccessToken);
  } catch (err) {
    throw new ApiError(
      400,
      err instanceof Error
        ? err.message
        : "Could not subscribe the page to lead notifications"
    );
  }

  writeCredentials(doc as IntegrationHydrated, { pageAccessToken });
  doc.connection = {
    ...(doc.connection ?? {}),
    externalId: page.id,
    externalName: page.name,
    needsReconnect: false,
  } as IntegrationConnection;
  doc.status = "connected";
  doc.lastError = undefined;
  // Connecting a page is an explicit act of intent, so start accepting leads straight away
  // rather than making someone find a second switch.
  doc.isActive = true;
  await doc.save();

  return getStatus(orgId);
}

// ------------------------------------------------------------------- status

export interface MetaStatus {
  /** Which of the four setup steps the organization has reached. */
  step: "app" | "login" | "page" | "ready";
  /** Their App ID is not a secret — showing it back confirms which app is wired up. */
  appId?: string | null;
  hasAppSecret: boolean;
  /** Pasted into their app's Webhooks product alongside the webhook URL. */
  verifyToken?: string | null;
  redirectUri: string;
  connected: boolean;
  accountName?: string | null;
  pageId?: string | null;
  pageName?: string | null;
  connectedAt?: Date | null;
  expiresAt?: Date | null;
  needsReconnect: boolean;
  isActive: boolean;
  /**
   * Two different things are both called "the webhook", and conflating them is what makes this
   * step confusing:
   *
   *  - `subscribed` — is THIS PAGE pointed at the app? We do that for them on page selection.
   *  - `webhookRegistered` — does the APP have a callback URL at all? One setting for the whole
   *    app, and until it exists Meta has nowhere to deliver to, however many pages subscribe.
   *
   * Both must be true before a lead arrives on its own. Verified against Meta, not assumed.
   */
  subscribed?: boolean | null;
  webhookRegistered?: boolean | null;
  /** Where the app currently delivers, when that is not us — e.g. an older tool still wired up. */
  webhookPointsAt?: string | null;
  subscriptionError?: string | null;
  /** False when PUBLIC_URL is localhost, which Meta can never reach. */
  webhookReachable: boolean;
  /** Minutes between automatic checks, after applying this org's override. 0 means off. */
  syncMinutes: number;
  /** Null when the org follows the platform default rather than having chosen a value. */
  syncMinutesOverride?: number | null;
  /** What they would fall back to if they cleared their choice. */
  syncMinutesDefault: number;
  forms?: Array<{ id: string; name: string; status?: string; leadsCount?: number }>;
  /**
   * Which forms feed this CRM. Empty means every form on the page — the sensible default,
   * since a page usually exists to generate leads for the business connecting it.
   */
  selectedFormIds: string[];
  lastImportAt?: Date | null;
  webhookUrl: string;
}

/**
 * The connected-state picture. It deliberately asks Meta whether the subscription is really in
 * place: "we saved a page id" and "Facebook will actually send us leads" are different claims,
 * and only the second one matters.
 */
export async function getStatus(orgId: string, options: { probe?: boolean } = {}): Promise<MetaStatus> {
  const probe = options.probe ?? true;
  const doc = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );

  const base: MetaStatus = {
    step: "app",
    hasAppSecret: false,
    redirectUri: redirectUri(),
    connected: false,
    needsReconnect: false,
    isActive: false,
    webhookUrl: "",
    selectedFormIds: [],
    webhookReachable: isPubliclyReachable(),
    syncMinutes: env.meta.syncMinutes,
    syncMinutesOverride: null,
    syncMinutesDefault: env.meta.syncMinutes,
  };
  if (!doc) return base;

  const credentials = credentialsOf(doc as IntegrationHydrated);
  const { appId, appSecret, verifyToken, userAccessToken, pageAccessToken } = credentials;
  const connection = (doc.connection ?? {}) as IntegrationConnection;

  const status: MetaStatus = {
    ...base,
    selectedFormIds: ((doc.config as { formIds?: string[] })?.formIds ?? []).filter(Boolean),
    syncMinutes: doc.syncMinutes ?? env.meta.syncMinutes,
    syncMinutesOverride: doc.syncMinutes ?? null,
    appId,
    hasAppSecret: Boolean(appSecret),
    verifyToken,
    webhookUrl: `${env.publicUrl}/api/v1${specFor("meta").webhookPath(doc.webhookToken)}`,
    // The step is derived from what is actually stored, so a half-finished setup reopens
    // exactly where it stalled rather than at the beginning.
    step: !appId || !appSecret
      ? "app"
      : !userAccessToken
        ? "login"
        : !connection.externalId || !pageAccessToken
          ? "page"
          : "ready",
    connected: Boolean(connection.externalId && pageAccessToken),
    accountName: connection.accountName,
    pageId: connection.externalId,
    pageName: connection.externalName,
    connectedAt: connection.connectedAt,
    expiresAt: connection.expiresAt,
    needsReconnect: Boolean(connection.needsReconnect),
    isActive: Boolean(doc.isActive),
    lastImportAt: connection.lastImportAt,
    subscribed: null,
  };

  if (!status.connected || !probe || !pageAccessToken || !connection.externalId || !appId || !appSecret) {
    return status;
  }

  try {
    const [subscribed, forms, appSubs] = await Promise.all([
      meta.isPageSubscribed({ appId, appSecret }, connection.externalId, pageAccessToken),
      meta.listForms(connection.externalId, pageAccessToken).catch(() => []),
      meta.listAppSubscriptions({ appId, appSecret }).catch(() => []),
    ]);
    status.subscribed = subscribed;

    const pageSub = appSubs.find((sub) => sub.object === "page");
    status.webhookRegistered = Boolean(pageSub?.active && pageSub.callback_url === status.webhookUrl);
    // Naming a different destination is worth showing: it usually means an older integration is
    // still receiving these leads, and overwriting it would silently break that.
    if (pageSub && pageSub.callback_url !== status.webhookUrl) {
      status.webhookPointsAt = pageSub.callback_url;
    }
    status.forms = forms.map((f) => ({
      id: f.id,
      name: f.name,
      status: f.status,
      leadsCount: f.leads_count,
    }));
  } catch (err) {
    status.subscriptionError = err instanceof Error ? err.message : "Could not reach Meta";
    if (err instanceof meta.MetaApiError && err.needsReconnect) {
      status.needsReconnect = true;
      await flagReconnect(doc as IntegrationHydrated, err.message);
    }
  }

  return status;
}

/**
 * Whether Meta could actually call us back. Meta verifies a callback URL by requesting it at the
 * moment it is registered, so a localhost address fails — through this API and equally through
 * the App Dashboard. Saying so up front saves a confusing round trip to Facebook.
 */
function isPubliclyReachable(): boolean {
  try {
    const url = new URL(env.publicUrl);
    if (url.protocol !== "https:") return false;
    return !["localhost", "127.0.0.1", "::1"].includes(url.hostname) && !url.hostname.endsWith(".local");
  } catch {
    return false;
  }
}

/**
 * Registers our callback URL on their app, so leads arrive on their own.
 *
 * This is the step the setup guide used to ask people to do by hand in the App Dashboard. It is
 * an ordinary API call, so there is no good reason to make somebody paste two strings into a
 * different website to achieve it.
 */
export async function registerWebhook(orgId: string): Promise<MetaStatus> {
  const doc = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );
  if (!doc) throw new ApiError(404, "Facebook isn't connected yet");

  const app = appOf(doc as IntegrationHydrated);
  const { verifyToken } = credentialsOf(doc as IntegrationHydrated);
  if (!verifyToken) throw new ApiError(400, "Save your app details again to generate a verify token");

  if (!isPubliclyReachable()) {
    throw new ApiError(
      400,
      `Meta has to reach this server to confirm the address, and it currently points at ${env.publicUrl}. ` +
        "Set PUBLIC_URL to a public HTTPS address (a tunnel like ngrok, or your deployed server) and try again."
    );
  }

  const callbackUrl = `${env.publicUrl}/api/v1${specFor("meta").webhookPath(doc.webhookToken)}`;

  try {
    await meta.registerAppWebhook(app, callbackUrl, verifyToken);
  } catch (err) {
    throw new ApiError(400, err instanceof Error ? err.message : "Meta rejected the webhook address");
  }

  return getStatus(orgId);
}

// ------------------------------------------------------------------- import

export interface ImportResult {
  fetched: number;
  created: number;
  duplicates: number;
  failed: number;
  forms: Array<{ id: string; name: string; fetched: number; error?: string }>;
}

/**
 * Pulls leads that already exist on the page's forms.
 *
 * This is the half of the integration that works without a public webhook URL, and it is also
 * what makes the first day useful: connecting on a Tuesday should not mean the sixty enquiries
 * from last month stay stranded inside Facebook.
 *
 * Re-running is safe. Every imported lead records its Meta id, and the ingest pipeline skips one
 * it has already stored, so a second import over the same window creates nothing and annotates
 * nothing.
 */
export async function importHistory(
  orgId: string,
  options: { formIds?: string[]; days?: number; limit?: number } = {}
): Promise<ImportResult> {
  const { doc, pageId, pageAccessToken } = await loadConnected(orgId);

  const since = options.days
    ? Math.floor((Date.now() - options.days * 86_400_000) / 1000)
    : undefined;
  const limit = Math.min(options.limit ?? 500, 1000);

  let forms: meta.LeadForm[];
  try {
    forms = await meta.listForms(pageId, pageAccessToken);
  } catch (err) {
    if (err instanceof meta.MetaApiError && err.needsReconnect) await flagReconnect(doc, err.message);
    throw new ApiError(400, err instanceof Error ? err.message : "Could not read the page's forms");
  }

  /*
   * Which forms to pull from, in order of authority: an explicit request, then the selection
   * saved on the integration, then everything. The saved selection is what makes the automatic
   * sync respect the choice too — a page can carry forms belonging to other campaigns or other
   * businesses entirely, and importing those would be somebody else's leads landing in this CRM.
   */
  const saved = ((doc.config as { formIds?: string[] })?.formIds ?? []).filter(Boolean);
  const restrictTo = options.formIds?.length ? options.formIds : saved;
  const wanted = restrictTo.length ? forms.filter((f) => restrictTo.includes(f.id)) : forms;

  const result: ImportResult = { fetched: 0, created: 0, duplicates: 0, failed: 0, forms: [] };
  let budget = limit;

  for (const form of wanted) {
    if (budget <= 0) break;

    try {
      const leads = await meta.fetchFormLeads(form.id, pageAccessToken, { since, limit: budget });
      result.forms.push({ id: form.id, name: form.name, fetched: leads.length });
      result.fetched += leads.length;
      budget -= leads.length;

      for (const lead of leads) {
        const outcome = await ingestLead(doc, meta.flattenLead(lead), {
          sourceDetail: meta.describeOrigin(lead) ?? form.name,
          externalId: lead.id,
          receivedAt: lead.created_time ? new Date(lead.created_time) : undefined,
        });
        if (outcome.status === "created") result.created += 1;
        else if (outcome.status === "duplicate") result.duplicates += 1;
        else result.failed += 1;
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : "Unknown error";
      result.forms.push({ id: form.id, name: form.name, fetched: 0, error });
      if (err instanceof meta.MetaApiError && err.needsReconnect) {
        await flagReconnect(doc, err.message);
        throw new ApiError(400, `${error} — reconnect Facebook and try again.`);
      }
    }
  }

  await Integration.updateOne({ _id: doc._id }, { $set: { "connection.lastImportAt": new Date() } });
  return result;
}

// --------------------------------------------------------------- disconnect

/**
 * Unsubscribes the page before forgetting the token, so Facebook stops sending leads we can no
 * longer attribute. A failure to unsubscribe doesn't block the disconnect — the local record is
 * still removed, and an orphaned subscription simply hits a webhook that no longer resolves.
 *
 * Their app registration survives: disconnecting a Facebook account is not a reason to make
 * someone re-enter the App ID and Secret they set up once.
 */
export async function disconnect(orgId: string): Promise<void> {
  const doc = await Integration.findOne({ organization: orgId, provider: "meta" }).select(
    "+credentials"
  );
  if (!doc) throw new ApiError(404, "Facebook isn't connected");

  const { pageAccessToken, appId, appSecret, verifyToken } = credentialsOf(doc as IntegrationHydrated);
  const pageId = doc.connection?.externalId;

  if (pageId && pageAccessToken) {
    await meta.unsubscribePage(pageId, pageAccessToken).catch(() => undefined);
  }

  doc.credentials = encryptJson({ appId, appSecret, verifyToken });
  doc.connection = {
    externalId: null,
    externalName: null,
    accountId: null,
    accountName: null,
    scopes: [],
    connectedAt: null,
    connectedBy: null,
    expiresAt: null,
    needsReconnect: false,
    lastImportAt: null,
  } as IntegrationConnection;
  doc.status = "not_configured";
  doc.isActive = false;
  doc.lastError = undefined;
  await doc.save();
}
