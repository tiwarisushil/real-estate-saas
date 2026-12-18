import { Types } from "mongoose";
import { Integration, IntegrationDocument } from "../../models/Integration";
import { IntegrationEvent } from "../../models/IntegrationEvent";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { defaultStatusKey } from "../leadStatus/leadStatus.service";
import { getSettings } from "../organization/orgSettings.service";
import { specFor } from "./providers";

/** Reads "a.b.0.c" out of a nested payload without throwing on missing links. */
function valueAt(source: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => {
    if (acc == null) return undefined;
    if (Array.isArray(acc)) {
      const index = Number(key);
      return Number.isInteger(index) ? acc[index] : undefined;
    }
    if (typeof acc === "object") return (acc as Record<string, unknown>)[key];
    return undefined;
  }, source);
}

function asString(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (Array.isArray(value)) return value.length ? String(value[0]).trim() : undefined;
  const str = String(value).trim();
  return str.length ? str : undefined;
}

export interface NormalisedLead {
  firstName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
  notes?: string;
  sourceDetail?: string;
  [key: string]: unknown;
}

/**
 * Applies the integration's fieldMapping to a raw payload. Adapters that already know the
 * platform's shape (Meta, Google) pre-flatten into a plain object first, so the same
 * mapping logic serves every provider.
 *
 * A mapping value may list several candidate paths separated by commas, and the first one that
 * yields a value wins. This matters because the same platform is not consistent with itself:
 * Meta sends `phone_number` on some forms and `phone` on others, and a single hardcoded key
 * turns every lead from the wrong kind of form into a silent failure.
 */
export function mapPayload(payload: unknown, mapping: Record<string, string>): NormalisedLead {
  const result: NormalisedLead = {};
  for (const [leadField, sourcePath] of Object.entries(mapping)) {
    for (const candidate of sourcePath.split(",")) {
      const value = asString(valueAt(payload, candidate.trim()));
      if (value !== undefined) {
        result[leadField] = value;
        break;
      }
    }
  }
  return result;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_KEY_RE = /phone|mobile|whatsapp|contact[_ ]?(no|number)/i;
const EMAIL_KEY_RE = /e-?mail/i;

/**
 * Last-resort recovery of the only two fields that decide whether a lead can exist at all.
 *
 * Lead forms are authored by marketers, not developers: questions get renamed, translated, and
 * duplicated, so the key carrying the phone number is genuinely unpredictable. Rather than drop
 * a real enquiry because a form used an unexpected label, look through what arrived for
 * something phone-shaped or email-shaped. The explicit mapping still wins when it matches.
 */
function recoverContact(payload: unknown, mapped: NormalisedLead): NormalisedLead {
  if (mapped.phone && mapped.email) return mapped;
  if (typeof payload !== "object" || payload === null) return mapped;

  for (const [key, raw] of Object.entries(payload as Record<string, unknown>)) {
    const value = asString(raw);
    if (!value) continue;

    if (!mapped.email && (EMAIL_KEY_RE.test(key) || EMAIL_RE.test(value)) && EMAIL_RE.test(value)) {
      mapped.email = value;
      continue;
    }
    // Digits only after stripping the punctuation people type, and long enough to be a real
    // number — so a postcode or a budget answer is not mistaken for one.
    if (!mapped.phone && PHONE_KEY_RE.test(key)) {
      const digits = value.replace(/[\s()+-]/g, "");
      if (/^\d{7,15}$/.test(digits)) mapped.phone = value;
    }
  }
  return mapped;
}

/** Keys that are plumbing rather than something the person answered. */
const NOISE_KEYS = new Set([
  "id", "lead_id", "leadgen_id", "created_time", "form_id", "form_name", "page_id",
  "ad_id", "adset_id", "campaign_id", "ad_name", "adset_name", "campaign_name",
  "platform", "is_organic", "inbox_url", "partner_name", "retailer_item_id",
]);

/** "what_your_budget_for_plots?" -> "What your budget for plots?" */
function humanise(text: string): string {
  const clean = text.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * The answers the lead fields have no home for — budget, timeline, property type.
 *
 * These are the most useful thing in a property enquiry and were previously thrown away. A
 * salesperson opening "wants a residential plot, 6-10 lakhs, site visit this week" is in a very
 * different position from one holding a name and a number.
 */
function extraAnswers(
  payload: unknown,
  consumed: Set<string>,
  used: Array<string | undefined>
): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;

  const alreadyShown = new Set(used.filter(Boolean) as string[]);
  const lines: string[] = [];
  for (const [key, raw] of Object.entries(payload as Record<string, unknown>)) {
    if (consumed.has(key) || NOISE_KEYS.has(key)) continue;
    const value = asString(raw);
    if (!value) continue;
    // The contact recovery may have taken a field the mapping never named. Repeating the phone
    // number inside the notes helps nobody.
    if (alreadyShown.has(value)) continue;
    lines.push(`${humanise(key)}: ${humanise(value)}`);
  }
  return lines.length ? lines.join(String.fromCharCode(10)) : undefined;
}

/** "Rahul Sharma" arrives as one field from most platforms; leads store the parts separately. */
function splitName(mapped: NormalisedLead): { firstName: string; lastName?: string } {
  const first = mapped.firstName?.trim();
  const last = mapped.lastName?.trim();

  if (first && last) return { firstName: first, lastName: last };
  if (first && first.includes(" ")) {
    const [head, ...rest] = first.split(/\s+/);
    return { firstName: head, lastName: rest.join(" ") };
  }
  return { firstName: first || "Unknown", lastName: last };
}

export interface IngestResult {
  status: "created" | "duplicate" | "failed";
  leadId?: string;
  error?: string;
}

/**
 * The one path every inbound lead takes: log the raw payload, map it, dedupe against
 * existing leads in the org, create (or annotate) the lead, and update counters.
 * Never throws — a webhook must always answer the platform, and failures live in the event log.
 */
export async function ingestLead(
  integration: IntegrationDocument,
  rawPayload: unknown,
  meta: { ip?: string; sourceDetail?: string; externalId?: string; receivedAt?: Date } = {}
): Promise<IngestResult> {
  const spec = specFor(integration.provider);

  /*
   * A platform's own id for the lead, when it has one. This is what makes pulling history
   * idempotent: the same Meta lead re-imported next week is recognised as the identical record
   * rather than as a fresh enquiry from someone who happens to share a phone number. It is
   * checked before anything is written, so a repeat import costs one query and stops.
   */
  if (meta.externalId) {
    const already = await Lead.findOne({
      organization: integration.organization,
      "customFields.externalId": meta.externalId,
    })
      .select("_id")
      .setOptions({ withDeleted: true });

    if (already) {
      return { status: "duplicate", leadId: already._id.toString() };
    }
  }

  const event = await IntegrationEvent.create({
    organization: integration.organization,
    integration: integration._id,
    provider: integration.provider,
    payload: rawPayload,
    ip: meta.ip,
    status: "received",
  });

  const bump = async (field: "created" | "duplicates" | "failed", extra: Record<string, unknown> = {}) => {
    await Integration.updateOne(
      { _id: integration._id },
      { $inc: { "stats.received": 1, [`stats.${field}`]: 1 }, $set: extra }
    );
  };

  try {
    const mapping = (integration.fieldMapping as Record<string, string>) ?? spec.defaultFieldMapping;
    const mapped = recoverContact(rawPayload, mapPayload(rawPayload, mapping));
    const { firstName, lastName } = splitName(mapped);
    const phone = mapped.phone;
    const email = mapped.email?.toLowerCase();

    // Everything the mapping claimed, so the leftovers can be kept rather than discarded.
    const consumed = new Set(
      Object.values(mapping).flatMap((path) => path.split(",").map((p) => p.trim()))
    );
    const answers = extraAnswers(rawPayload, consumed, [
      mapped.phone,
      mapped.email,
      mapped.firstName,
      mapped.lastName,
    ]);

    if (!phone && !email) {
      // Naming what did arrive turns an unactionable message into an obvious fix — the mapping
      // is editable a few inches above the event log that shows this.
      const keys = typeof rawPayload === "object" && rawPayload !== null
        ? Object.keys(rawPayload as Record<string, unknown>).slice(0, 8).join(", ")
        : "nothing";
      const error = `No phone or email found. The payload contained: ${keys}`;
      await IntegrationEvent.updateOne({ _id: event._id }, { $set: { status: "failed", error } });
      await bump("failed", { lastError: error, status: "error" });
      return { status: "failed", error };
    }

    // Same person, same org — annotate the existing lead instead of creating a rival record.
    const duplicate = await Lead.findOne({
      organization: integration.organization,
      $or: [...(phone ? [{ phone }] : []), ...(email ? [{ email }] : [])],
    });

    if (duplicate) {
      await LeadActivity.create({
        lead: duplicate._id,
        type: "note",
        title: `Duplicate enquiry from ${spec.label}`,
        description: meta.sourceDetail ? `Campaign/form: ${meta.sourceDetail}` : undefined,
      });
      await IntegrationEvent.updateOne(
        { _id: event._id },
        { $set: { status: "duplicate", lead: duplicate._id } }
      );
      await bump("duplicates", { lastLeadAt: new Date(), status: "connected", lastError: null });
      return { status: "duplicate", leadId: duplicate._id.toString() };
    }

    const defaults = (integration.defaults ?? {}) as {
      project?: Types.ObjectId | null;
      assignedTo?: Types.ObjectId | null;
      priority?: string;
    };
    const lead = await Lead.create({
      organization: integration.organization,
      firstName,
      lastName,
      phone: phone ?? "",
      email,
      // Land on the org's own first stage — the schema default would be stale for any org
      // that has renamed or retired the seeded "new" status.
      status: await defaultStatusKey(integration.organization.toString()),
      source: spec.leadSource,
      sourceDetail: mapped.sourceDetail ?? meta.sourceDetail,
      // The mapped note first, then the form's own answers — budget, timeline, property type.
      notes: [mapped.notes, answers].filter(Boolean).join(String.fromCharCode(10, 10)) || undefined,
      project: defaults.project ?? null,
      // The integration's own default wins; the org-wide fallback catches the rest so a
      // captured lead is never left with no owner at all.
      assignedTo: defaults.assignedTo ?? (await getSettings(integration.organization.toString())).defaultAssignee,
      priority: defaults.priority ?? "medium",
      // Integration-created leads have no human author; createdBy falls back to the
      // configured owner so the required ref is satisfied without inventing a user.
      createdBy: defaults.assignedTo ?? integration.createdBy,
      customFields: {
        integrationEventId: event._id.toString(),
        ...(meta.externalId ? { externalId: meta.externalId } : {}),
      },
      // A historical import should keep the date the enquiry actually came in, otherwise every
      // backfilled lead looks like it arrived the moment the integration was switched on and
      // the reports read as a spike that never happened.
      ...(meta.receivedAt ? { createdAt: meta.receivedAt } : {}),
    });

    await LeadActivity.create({
      lead: lead._id,
      type: "note",
      title: `Captured from ${spec.label}`,
      description: meta.sourceDetail ? `Campaign/form: ${meta.sourceDetail}` : undefined,
    });

    await IntegrationEvent.updateOne({ _id: event._id }, { $set: { status: "created", lead: lead._id } });
    await bump("created", { lastLeadAt: new Date(), status: "connected", lastError: null });

    return { status: "created", leadId: lead._id.toString() };
  } catch (err) {
    const error = err instanceof Error ? err.message : "Unknown ingest failure";
    await IntegrationEvent.updateOne({ _id: event._id }, { $set: { status: "failed", error } });
    await bump("failed", { lastError: error, status: "error" });
    return { status: "failed", error };
  }
}

/**
 * Records a failure that happened before mapping (e.g. Meta's Graph API fetch failed), so the
 * event log shows the real cause instead of a downstream "no phone or email" symptom.
 */
export async function recordFailure(
  integration: IntegrationDocument,
  payload: unknown,
  error: string,
  ip?: string
): Promise<void> {
  await IntegrationEvent.create({
    organization: integration.organization,
    integration: integration._id,
    provider: integration.provider,
    payload,
    status: "failed",
    error,
    ip,
  });
  await Integration.updateOne(
    { _id: integration._id },
    { $inc: { "stats.received": 1, "stats.failed": 1 }, $set: { lastError: error, status: "error" } }
  );
}

/** Replays a stored payload — used by the retry action on a failed event. */
export async function replayEvent(orgId: string, eventId: string): Promise<IngestResult> {
  const event = await IntegrationEvent.findOne({
    _id: eventId,
    organization: new Types.ObjectId(orgId),
  });
  if (!event) return { status: "failed", error: "Event not found" };

  const integration = await Integration.findById(event.integration).select("+credentials");
  if (!integration) return { status: "failed", error: "Integration no longer exists" };

  return ingestLead(integration, event.payload, { ip: event.ip ?? undefined });
}
