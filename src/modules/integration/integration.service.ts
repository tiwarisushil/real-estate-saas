import { Types } from "mongoose";
import { env } from "../../config/env";
import { Integration, INTEGRATION_PROVIDERS, IntegrationProvider } from "../../models/Integration";
import { IntegrationEvent } from "../../models/IntegrationEvent";
import { ApiError } from "../../utils/ApiError";
import { decryptJson, encryptJson, maskSecret, randomToken } from "../../utils/crypto";
import { PROVIDER_SPECS, specFor } from "./providers";

/** Sentinel the UI sends back for an unchanged secret — must never overwrite the stored value. */
const UNCHANGED = "__unchanged__";

export interface IntegrationView {
  _id: string;
  provider: IntegrationProvider;
  label: string;
  isActive: boolean;
  status: string;
  config: Record<string, unknown>;
  fieldMapping: Record<string, string>;
  defaults: Record<string, unknown>;
  webhookUrl: string;
  stats: { received: number; created: number; duplicates: number; failed: number };
  /** When a lead last actually arrived. */
  lastLeadAt?: Date;
  /**
   * When we last asked the provider, whether or not anything came back. Without this, a card
   * showing only "last lead" is indistinguishable from one that has quietly stopped working.
   */
  lastCheckedAt?: Date;
  lastError?: string;
  /** Masked hints only — plaintext secrets never leave the server. */
  credentialHints: Record<string, string | null>;
  configured: boolean;
  /** For OAuth providers: the page or account leads are coming from, for the card. */
  connectedTo?: string | null;
}

function webhookUrl(provider: IntegrationProvider, token: string): string {
  return `${env.publicUrl}/api/v1${specFor(provider).webhookPath(token)}`;
}

function toView(doc: {
  _id: Types.ObjectId;
  provider: IntegrationProvider;
  isActive?: boolean | null;
  status?: string | null;
  config?: unknown;
  fieldMapping?: unknown;
  defaults?: unknown;
  webhookToken: string;
  stats?: { received?: number; created?: number; duplicates?: number; failed?: number } | null;
  lastLeadAt?: Date | null;
  lastError?: string | null;
  credentials?: string | null;
  connection?: {
    externalId?: string | null;
    externalName?: string | null;
    lastImportAt?: Date | null;
  } | null;
}): IntegrationView {
  const spec = specFor(doc.provider);

  let decrypted: Record<string, string> = {};
  if (doc.credentials) {
    try {
      decrypted = decryptJson<Record<string, string>>(doc.credentials);
    } catch {
      // A key rotation or corrupt blob shouldn't break the list — surface it as unconfigured.
      decrypted = {};
    }
  }

  const credentialHints: Record<string, string | null> = {};
  for (const field of spec.credentialFields) {
    credentialHints[field.key] = maskSecret(decrypted[field.key]);
  }

  const requiredKeys = spec.credentialFields.filter((f) => f.required).map((f) => f.key);
  // For an OAuth provider, having the app credentials on file is only half the job — nothing
  // arrives until an account is actually connected and a page chosen. "Configured" has to mean
  // the whole thing, or the list would show a green light on a setup that captures nothing.
  const configured = spec.oauth
    ? requiredKeys.every((key) => Boolean(decrypted[key])) && Boolean(doc.connection?.externalId)
    : requiredKeys.every((key) => Boolean(decrypted[key]));

  return {
    _id: doc._id.toString(),
    provider: doc.provider,
    label: spec.label,
    isActive: doc.isActive ?? false,
    status: doc.status ?? "not_configured",
    config: (doc.config as Record<string, unknown>) ?? {},
    fieldMapping: (doc.fieldMapping as Record<string, string>) ?? spec.defaultFieldMapping,
    defaults: (doc.defaults as Record<string, unknown>) ?? {},
    webhookUrl: webhookUrl(doc.provider, doc.webhookToken),
    stats: {
      received: doc.stats?.received ?? 0,
      created: doc.stats?.created ?? 0,
      duplicates: doc.stats?.duplicates ?? 0,
      failed: doc.stats?.failed ?? 0,
    },
    lastLeadAt: doc.lastLeadAt ?? undefined,
    lastCheckedAt: doc.connection?.lastImportAt ?? undefined,
    lastError: doc.lastError ?? undefined,
    credentialHints,
    configured,
    connectedTo: doc.connection?.externalName ?? null,
  };
}

/** Every provider always appears in the UI; rows are created lazily on first save. */
export async function listIntegrations(orgId: string): Promise<IntegrationView[]> {
  const existing = await Integration.find({ organization: orgId }).select("+credentials");
  const byProvider = new Map(existing.map((doc) => [doc.provider, doc]));

  return INTEGRATION_PROVIDERS.map((provider) => {
    const doc = byProvider.get(provider);
    if (doc) return toView(doc);

    const spec = specFor(provider);
    return {
      _id: "",
      provider,
      label: spec.label,
      isActive: false,
      status: "not_configured",
      config: {},
      fieldMapping: spec.defaultFieldMapping,
      defaults: {},
      webhookUrl: "",
      stats: { received: 0, created: 0, duplicates: 0, failed: 0 },
      credentialHints: Object.fromEntries(spec.credentialFields.map((f) => [f.key, null])),
      configured: false,
    };
  });
}

export function describeProviders() {
  return INTEGRATION_PROVIDERS.map((provider) => {
    const spec = PROVIDER_SPECS[provider];
    return {
      provider,
      label: spec.label,
      leadSource: spec.leadSource,
      credentialFields: spec.credentialFields,
      configFields: spec.configFields,
      defaultFieldMapping: spec.defaultFieldMapping,
      setupHint: spec.setupHint,
      oauth: spec.oauth ?? false,
      setupSteps: spec.setupSteps ?? [],
    };
  });
}

export interface UpsertInput {
  credentials?: Record<string, string>;
  config?: Record<string, unknown>;
  fieldMapping?: Record<string, string>;
  defaults?: { project?: string | null; assignedTo?: string | null; priority?: string };
  isActive?: boolean;
  syncMinutes?: number | null;
}

export async function upsertIntegration(
  orgId: string,
  userId: string,
  provider: IntegrationProvider,
  input: UpsertInput
): Promise<IntegrationView> {
  const spec = specFor(provider);
  const doc =
    (await Integration.findOne({ organization: orgId, provider }).select("+credentials")) ??
    new Integration({
      organization: orgId,
      provider,
      webhookToken: randomToken(),
      fieldMapping: spec.defaultFieldMapping,
      createdBy: userId,
    });

  if (input.credentials) {
    const current = doc.credentials ? decryptJson<Record<string, string>>(doc.credentials) : {};
    const next = { ...current };

    for (const field of spec.credentialFields) {
      const incoming = input.credentials[field.key];
      if (incoming === undefined) continue;
      // Blank or the sentinel means "leave what's stored alone".
      if (incoming === UNCHANGED || incoming === "") continue;
      next[field.key] = incoming;
    }

    doc.credentials = encryptJson(next);
  }

  if (input.config) doc.config = { ...(doc.config as object), ...input.config };
  if (input.fieldMapping) doc.fieldMapping = input.fieldMapping;
  if (input.defaults) {
    doc.defaults = {
      project: input.defaults.project ? new Types.ObjectId(input.defaults.project) : null,
      assignedTo: input.defaults.assignedTo ? new Types.ObjectId(input.defaults.assignedTo) : null,
      priority: (input.defaults.priority as "hot" | "warm" | "cold" | "medium") ?? "medium",
    };
  }
  if (input.isActive !== undefined) doc.isActive = input.isActive;
  if (input.syncMinutes !== undefined) doc.syncMinutes = input.syncMinutes;

  // Saving valid credentials clears a previous failure so status reflects the new attempt.
  const view = toView({ ...doc.toObject(), _id: doc._id, credentials: doc.credentials });
  if (view.configured && doc.status === "not_configured") doc.status = "connected";
  if (!view.configured) doc.status = "not_configured";

  await doc.save();
  return toView({ ...doc.toObject(), _id: doc._id, credentials: doc.credentials });
}

export async function regenerateToken(orgId: string, provider: IntegrationProvider): Promise<IntegrationView> {
  const doc = await Integration.findOne({ organization: orgId, provider }).select("+credentials");
  if (!doc) throw new ApiError(404, "Integration is not configured yet");

  doc.webhookToken = randomToken();
  await doc.save();
  return toView({ ...doc.toObject(), _id: doc._id, credentials: doc.credentials });
}

export async function deleteIntegration(orgId: string, provider: IntegrationProvider): Promise<void> {
  const doc = await Integration.findOneAndDelete({ organization: orgId, provider });
  if (!doc) throw new ApiError(404, "Integration is not configured yet");
  await IntegrationEvent.deleteMany({ integration: doc._id });
}

export async function listEvents(orgId: string, provider?: IntegrationProvider, limit = 50) {
  const filter: Record<string, unknown> = { organization: new Types.ObjectId(orgId) };
  if (provider) filter.provider = provider;

  return IntegrationEvent.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    // Capture events name the lead they created, whether or not it was later removed.
    // The project and owner are the two things someone checks after "did it arrive" — a lead
    // landing with no project is the usual sign the integration's defaults were never set.
    .populate({
      path: "lead",
      select: "firstName lastName phone status project assignedTo",
      options: { withDeleted: true },
      populate: [
        { path: "project", select: "name" },
        { path: "assignedTo", select: "firstName lastName" },
      ],
    })
    .lean();
}

/**
 * Confirms stored credentials are decryptable and complete. It deliberately does not call
 * the provider — a live check needs real tokens, and this is what tells the user whether
 * the server can read what they saved.
 */
export async function testIntegration(orgId: string, provider: IntegrationProvider) {
  const doc = await Integration.findOne({ organization: orgId, provider }).select("+credentials");
  if (!doc) throw new ApiError(404, "Integration is not configured yet");

  const spec = specFor(provider);
  const missing: string[] = [];

  let credentials: Record<string, string> = {};
  if (doc.credentials) {
    try {
      credentials = decryptJson<Record<string, string>>(doc.credentials);
    } catch {
      throw new ApiError(500, "Stored credentials could not be decrypted — re-enter them and save again");
    }
  }

  for (const field of spec.credentialFields) {
    if (field.required && !credentials[field.key]) missing.push(field.label);
  }

  const ok = missing.length === 0;
  await Integration.updateOne(
    { _id: doc._id },
    { $set: { status: ok ? "connected" : "not_configured", lastError: ok ? null : `Missing: ${missing.join(", ")}` } }
  );

  return {
    ok,
    missing,
    webhookUrl: webhookUrl(provider, doc.webhookToken),
    message: ok
      ? "Credentials are stored and readable. Send a test lead from the platform to confirm end to end."
      : `Still missing: ${missing.join(", ")}`,
  };
}
