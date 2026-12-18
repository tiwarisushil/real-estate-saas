import { env } from "../../config/env";

/**
 * Thin wrapper over the Facebook Graph API.
 *
 * Every call goes through `graph()` so that Meta's error envelope — which arrives with a 400
 * carrying the real explanation in the body — becomes a readable message instead of
 * "Request failed with status code 400". Those messages are shown to the person who clicked
 * Connect, so they need to say things like "the page access token has expired", not "OAuthException".
 */

const BASE = "https://graph.facebook.com";

export interface MetaError {
  message: string;
  type?: string;
  code?: number;
  error_subcode?: number;
}

export class MetaApiError extends Error {
  readonly code?: number;
  readonly subcode?: number;

  constructor(error: MetaError, context: string) {
    super(`${context}: ${error.message}`);
    this.name = "MetaApiError";
    this.code = error.code;
    this.subcode = error.error_subcode;
  }

  /**
   * True when Meta is telling us the token is dead rather than that the request was wrong —
   * expired, password changed, permission revoked, user removed from the page. These are the
   * cases where the only fix is for the org to reconnect, so the UI says exactly that.
   */
  get needsReconnect(): boolean {
    return this.code === 190 || this.code === 102 || this.code === 463 || this.code === 467;
  }
}

function url(path: string, params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  return `${BASE}/${env.meta.apiVersion}/${path.replace(/^\//, "")}?${search.toString()}`;
}

async function graph<T>(
  path: string,
  params: Record<string, string | undefined>,
  context: string,
  init?: RequestInit
): Promise<T> {
  const response = await fetch(url(path, params), init);
  const body = (await response.json().catch(() => ({}))) as { error?: MetaError } & T;

  if (body.error) throw new MetaApiError(body.error, context);
  if (!response.ok) {
    throw new MetaApiError({ message: `Graph API returned ${response.status}` }, context);
  }
  return body as T;
}

/**
 * The organization's own Facebook app. Every org registers one and holds their own relationship
 * with Meta, so app credentials are passed in per call rather than read from platform config.
 */
export interface MetaApp {
  appId: string;
  appSecret: string;
}

// --------------------------------------------------------------------- tokens

export interface TokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
}

/** Step one of the OAuth dance: the one-time code from the redirect becomes a short-lived token. */
export async function exchangeCode(
  app: MetaApp,
  code: string,
  redirectUri: string
): Promise<TokenResponse> {
  return graph<TokenResponse>(
    "oauth/access_token",
    {
      client_id: app.appId,
      client_secret: app.appSecret,
      redirect_uri: redirectUri,
      code,
    },
    "Could not exchange the login code"
  );
}

/**
 * Step two: trade the ~1 hour token for a ~60 day one. Page tokens derived from a long-lived
 * user token do not themselves expire, which is what makes an unattended integration possible —
 * so this step is not optional.
 */
export async function exchangeForLongLived(
  app: MetaApp,
  shortLivedToken: string
): Promise<TokenResponse> {
  return graph<TokenResponse>(
    "oauth/access_token",
    {
      grant_type: "fb_exchange_token",
      client_id: app.appId,
      client_secret: app.appSecret,
      fb_exchange_token: shortLivedToken,
    },
    "Could not extend the access token"
  );
}

export interface TokenDebug {
  is_valid: boolean;
  expires_at?: number;
  data_access_expires_at?: number;
  scopes?: string[];
  /**
   * Which assets each permission was actually granted on. This is the authoritative record of
   * what the person ticked in the consent dialog — and, unlike /me/accounts, it is reliable.
   */
  granular_scopes?: Array<{ scope: string; target_ids?: string[] }>;
  user_id?: string;
}

/** Asks Meta what a token actually is — used to show a real expiry date and the granted scopes. */
export async function debugToken(app: MetaApp, token: string): Promise<TokenDebug> {
  const result = await graph<{ data: TokenDebug }>(
    "debug_token",
    { input_token: token, access_token: `${app.appId}|${app.appSecret}` },
    "Could not inspect the access token"
  );
  return result.data;
}

// ---------------------------------------------------------------------- pages

export interface MetaPage {
  id: string;
  name: string;
  access_token: string;
  category?: string;
  tasks?: string[];
}

/**
 * The pages this person can act for, according to /me/accounts.
 *
 * Treat an empty result as "no answer" rather than "no pages". This endpoint returns [] in
 * several ordinary situations — notably when the page is owned by a business portfolio and the
 * app has not been granted business_management — even though the person clearly granted access
 * to that page moments earlier. `pagesFromGrant` is the reliable source; this is a supplement.
 */
export async function listPages(userAccessToken: string): Promise<MetaPage[]> {
  const result = await graph<{ data: MetaPage[] }>(
    "me/accounts",
    { access_token: userAccessToken, fields: "id,name,access_token,category", limit: "100" },
    "Could not read your Facebook pages"
  );
  return result.data ?? [];
}

/** One page, addressed directly by id. Works when /me/accounts comes back empty. */
export async function fetchPage(
  pageId: string,
  userAccessToken: string
): Promise<{ id: string; name?: string; category?: string }> {
  return graph<{ id: string; name?: string; category?: string }>(
    pageId,
    { access_token: userAccessToken, fields: "id,name,category" },
    "Could not read that Facebook page"
  );
}

/**
 * The page's own access token, derived from the user token.
 *
 * Page tokens are what every later call uses — fetching a lead, listing forms, subscribing to
 * webhooks — and Meta rate-limits them per page rather than per user, which is why the lead ads
 * documentation tells you to use them rather than a user token.
 */
export async function fetchPageToken(pageId: string, userAccessToken: string): Promise<string> {
  const result = await graph<{ id: string; access_token?: string }>(
    pageId,
    { access_token: userAccessToken, fields: "access_token" },
    "Could not get an access token for that page"
  );
  if (!result.access_token) {
    throw new MetaApiError(
      { message: "Meta returned no access token for this page — the account may not administer it" },
      "Could not get an access token for that page"
    );
  }
  return result.access_token;
}

/**
 * The pages the person actually granted, read out of the token itself.
 *
 * This is the fix for the most confusing failure in the whole flow: consent succeeds, the page
 * was plainly ticked on Facebook's screen, and then our page list comes back empty because
 * /me/accounts declined to mention it. The grant is recorded in the token's granular scopes, so
 * that is what we read.
 */
export async function pagesFromGrant(
  app: MetaApp,
  userAccessToken: string
): Promise<Array<{ id: string; canManageLeads: boolean }>> {
  const info = await debugToken(app, userAccessToken);
  const byPage = new Map<string, Set<string>>();

  for (const grant of info.granular_scopes ?? []) {
    for (const id of grant.target_ids ?? []) {
      const scopes = byPage.get(id) ?? new Set<string>();
      scopes.add(grant.scope);
      byPage.set(id, scopes);
    }
  }

  return [...byPage.entries()].map(([id, scopes]) => ({
    id,
    // Granting the app on a page and granting it leads on that page are separate ticks.
    canManageLeads: scopes.has("leads_retrieval"),
  }));
}

export async function fetchProfile(userAccessToken: string): Promise<{ id: string; name: string }> {
  return graph<{ id: string; name: string }>(
    "me",
    { access_token: userAccessToken, fields: "id,name" },
    "Could not read your Facebook profile"
  );
}

/**
 * Points the page's leadgen events at this app. Without it Meta accepts the page connection and
 * then never sends anything, which is the single most common "it's connected but no leads
 * arrive" complaint.
 */
export async function subscribePage(pageId: string, pageAccessToken: string): Promise<void> {
  await graph<{ success: boolean }>(
    `${pageId}/subscribed_apps`,
    { access_token: pageAccessToken, subscribed_fields: "leadgen" },
    "Could not subscribe the page to lead notifications",
    { method: "POST" }
  );
}

export async function unsubscribePage(pageId: string, pageAccessToken: string): Promise<void> {
  await graph<{ success: boolean }>(
    `${pageId}/subscribed_apps`,
    { access_token: pageAccessToken },
    "Could not unsubscribe the page",
    { method: "DELETE" }
  );
}

/** Confirms the subscription actually exists — the connected screen shows this, not our own guess. */
export async function isPageSubscribed(
  app: MetaApp,
  pageId: string,
  pageAccessToken: string
): Promise<boolean> {
  const result = await graph<{ data: Array<{ id: string; subscribed_fields?: string[] }> }>(
    `${pageId}/subscribed_apps`,
    { access_token: pageAccessToken },
    "Could not check the page subscription"
  );
  return (result.data ?? []).some(
    (subscribed) =>
      subscribed.id === app.appId && (subscribed.subscribed_fields ?? []).includes("leadgen")
  );
}

// ---------------------------------------------------------------------- forms

export interface LeadForm {
  id: string;
  name: string;
  status?: string;
  leads_count?: number;
}

export async function listForms(pageId: string, pageAccessToken: string): Promise<LeadForm[]> {
  const result = await graph<{ data: LeadForm[] }>(
    `${pageId}/leadgen_forms`,
    { access_token: pageAccessToken, fields: "id,name,status,leads_count", limit: "100" },
    "Could not read the lead forms on this page"
  );
  return result.data ?? [];
}

export interface RawLead {
  id: string;
  created_time?: string;
  campaign_name?: string;
  adset_name?: string;
  ad_name?: string;
  form_id?: string;
  field_data?: Array<{ name: string; values: string[] }>;
}

/** Meta's webhook carries only an id, so the real answers are fetched separately. */
export async function fetchLead(leadgenId: string, pageAccessToken: string): Promise<RawLead> {
  return graph<RawLead>(
    leadgenId,
    {
      access_token: pageAccessToken,
      fields: "id,created_time,field_data,campaign_name,adset_name,ad_name,form_id",
    },
    "Could not fetch the lead from Meta"
  );
}

/**
 * Historical leads for one form, newest first, following Meta's cursor pagination.
 *
 * `since` is a unix timestamp. It is what stops a re-import from walking years of history:
 * the caller passes the last import point, and Meta filters server-side.
 */
export async function fetchFormLeads(
  formId: string,
  pageAccessToken: string,
  options: { since?: number; limit?: number } = {}
): Promise<RawLead[]> {
  const cap = options.limit ?? 500;
  const collected: RawLead[] = [];
  let next: string | undefined;

  while (collected.length < cap) {
    const page: { data?: RawLead[]; paging?: { next?: string } } = next
      ? ((await (await fetch(next)).json()) as { data?: RawLead[]; paging?: { next?: string } })
      : await graph<{ data?: RawLead[]; paging?: { next?: string } }>(
          `${formId}/leads`,
          {
            access_token: pageAccessToken,
            fields: "id,created_time,field_data,campaign_name,adset_name,ad_name,form_id",
            limit: "100",
            filtering: options.since
              ? JSON.stringify([
                  { field: "time_created", operator: "GREATER_THAN", value: options.since },
                ])
              : undefined,
          },
          "Could not read leads from this form"
        );

    const batch = page.data ?? [];
    collected.push(...batch);
    next = page.paging?.next;
    if (!next || batch.length === 0) break;
  }

  return collected.slice(0, cap);
}

/** Flattens `field_data` into the plain object the shared field mapper addresses by key. */
export function flattenLead(lead: RawLead): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const field of lead.field_data ?? []) {
    flat[field.name] = field.values?.[0] ?? "";
  }
  return flat;
}

/** The campaign/ad wording a salesperson recognises, for the lead's source detail. */
export function describeOrigin(lead: RawLead): string | undefined {
  return lead.campaign_name ?? lead.ad_name ?? lead.adset_name ?? undefined;
}

// ------------------------------------------------------- app-level webhook

/**
 * An app access token — the app's own identity, not a person's. Safe to build locally from the
 * two secrets we already hold, and the only thing that can read or change app-level settings.
 */
function appToken(app: MetaApp): string {
  return `${app.appId}|${app.appSecret}`;
}

export interface AppSubscription {
  object: string;
  callback_url: string;
  active: boolean;
  fields?: Array<{ name: string } | string>;
}

/** What this app is currently configured to receive, and where it sends it. */
export async function listAppSubscriptions(app: MetaApp): Promise<AppSubscription[]> {
  const result = await graph<{ data: AppSubscription[] }>(
    `${app.appId}/subscriptions`,
    { access_token: appToken(app) },
    "Could not read the app's webhook settings"
  );
  return result.data ?? [];
}

/**
 * Registers the callback URL on the app itself — the step people otherwise do by hand in the
 * App Dashboard under Webhooks → Page.
 *
 * Worth being clear about what happens here: Meta immediately calls the callback URL back with
 * a verification challenge before accepting it. So the URL must already be publicly reachable
 * over HTTPS at the moment of this call. A localhost URL cannot succeed — not through this API,
 * and not by pasting it into the dashboard either.
 */
export async function registerAppWebhook(
  app: MetaApp,
  callbackUrl: string,
  verifyToken: string
): Promise<void> {
  await graph<{ success: boolean }>(
    `${app.appId}/subscriptions`,
    {
      access_token: appToken(app),
      object: "page",
      callback_url: callbackUrl,
      fields: "leadgen",
      verify_token: verifyToken,
      include_values: "true",
    },
    "Could not register the webhook with Meta",
    { method: "POST" }
  );
}
