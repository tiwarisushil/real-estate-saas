import { Types } from "mongoose";
import { Lead } from "../../models/Lead";
import { LeadActivity } from "../../models/LeadActivity";
import { Project } from "../../models/Project";
import { User } from "../../models/User";
import { ApiError } from "../../utils/ApiError";
import { parseCsv } from "../../utils/csv";
import { defaultStatusKey, listStatuses } from "../leadStatus/leadStatus.service";
import { listVocabulary } from "../vocabulary/vocabulary.service";
import { getSettings } from "../organization/orgSettings.service";
import { applyOwnershipChange, personName } from "./assignment.service";

/** One import at a time is already a lot of leads; beyond this the file wants splitting. */
export const MAX_IMPORT_ROWS = 2000;

/**
 * Lead fields a column can be mapped onto. Everything else in the file is ignored rather
 * than guessed at — a broker's spreadsheet has a dozen columns nobody wants in the CRM.
 */
export const IMPORT_FIELDS = [
  "firstName",
  "lastName",
  "phone",
  "alternatePhone",
  "email",
  "source",
  "sourceDetail",
  "status",
  "priority",
  "budgetMin",
  "budgetMax",
  "notes",
  "tags",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Header spellings seen in the wild, normalised, mapped to the field they mean. */
const HEADER_HINTS: Record<string, ImportField> = {
  name: "firstName",
  firstname: "firstName",
  fname: "firstName",
  full_name: "firstName",
  customer_name: "firstName",
  client_name: "firstName",
  lead_name: "firstName",
  lastname: "lastName",
  surname: "lastName",
  lname: "lastName",
  phone: "phone",
  mobile: "phone",
  contact: "phone",
  contact_no: "phone",
  mobile_no: "phone",
  phone_number: "phone",
  whatsapp: "alternatePhone",
  alternate_phone: "alternatePhone",
  alt_phone: "alternatePhone",
  secondary_phone: "alternatePhone",
  email: "email",
  email_id: "email",
  mail: "email",
  source: "source",
  lead_source: "source",
  channel: "source",
  campaign: "sourceDetail",
  source_detail: "sourceDetail",
  sub_source: "sourceDetail",
  status: "status",
  stage: "status",
  lead_status: "status",
  priority: "priority",
  budget: "budgetMin",
  budget_min: "budgetMin",
  min_budget: "budgetMin",
  budget_max: "budgetMax",
  max_budget: "budgetMax",
  notes: "notes",
  remarks: "notes",
  comment: "notes",
  comments: "notes",
  message: "notes",
  requirement: "notes",
  tags: "tags",
};

function normaliseHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[\s.-]+/g, "_").replace(/[^a-z0-9_]/g, "");
}

/** Best guess at which lead field each column holds, for the mapping step to start from. */
export function suggestMapping(headers: string[]): Record<number, ImportField | null> {
  const used = new Set<ImportField>();
  const mapping: Record<number, ImportField | null> = {};

  headers.forEach((header, index) => {
    const key = normaliseHeader(header);
    // An exact field name wins over a hint, so a file exported from this CRM round-trips.
    const guess: ImportField | null = (IMPORT_FIELDS as readonly string[]).includes(key)
      ? (key as ImportField)
      : (HEADER_HINTS[key] ?? null);

    // Two columns cannot feed the same field; the first wins and the second is left unset
    // for the user to decide.
    if (guess && !used.has(guess)) {
      used.add(guess);
      mapping[index] = guess;
    } else {
      mapping[index] = null;
    }
  });

  return mapping;
}

export interface ImportDefaults {
  source?: string;
  status?: string;
  priority?: string;
  project?: string | null;
  assignedTo?: string | null;
}

export interface ImportOptions {
  mapping: Record<string, ImportField | null>;
  defaults: ImportDefaults;
  /** Skip rows whose phone or email already exists. Off means import them anyway. */
  skipDuplicates: boolean;
  /** True for the preview pass: everything is checked, nothing is written. */
  dryRun: boolean;
}

export interface RowIssue {
  /** 1-based line number in the file as the user sees it, header included. */
  line: number;
  name: string;
  phone: string;
  reason: string;
}

export interface ImportResult {
  totalRows: number;
  created: number;
  duplicates: RowIssue[];
  failed: RowIssue[];
  /** First few rows as they would be created, so the mapping can be eyeballed before committing. */
  sample: Array<Record<string, unknown>>;
  dryRun: boolean;
}

/** Matches a CSV cell against the org's own labels or keys for a pick-list. */
function resolveKey(
  entries: Array<{ key: string; label: string }>,
  value: string | undefined
): string | undefined {
  if (!value) return undefined;
  const needle = value.trim().toLowerCase();
  if (!needle) return undefined;
  const match = entries.find(
    (entry) => entry.key.toLowerCase() === needle || entry.label.toLowerCase() === needle
  );
  return match?.key;
}

function toNumber(value?: string): number | undefined {
  if (!value) return undefined;
  // "₹45,00,000" and "45 lakh" are both common; strip anything that isn't part of a number.
  const cleaned = value.replace(/[^0-9.]/g, "");
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Splits "Ramesh Kumar Iyer" when the file only has one name column. */
function splitName(value: string): { firstName: string; lastName?: string } {
  const parts = value.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

/**
 * Reads a CSV of leads and, unless this is a dry run, creates them.
 *
 * The dry run is the point of the whole thing: an import that half-succeeds leaves a
 * database nobody can untangle — some leads in, some not, duplicates against records that
 * were themselves created a moment earlier. So every row is validated first and the caller
 * gets the same report they would have got, without anything being written.
 */
export async function importLeads(
  orgId: string,
  performedBy: string,
  fileText: string,
  options: ImportOptions
): Promise<ImportResult> {
  const rows = parseCsv(fileText);
  if (rows.length < 2) {
    throw new ApiError(400, "That file has no rows under its header");
  }

  const body = rows.slice(1);
  if (body.length > MAX_IMPORT_ROWS) {
    throw new ApiError(
      400,
      `That file has ${body.length} rows — import at most ${MAX_IMPORT_ROWS} at a time`
    );
  }

  const [statuses, sources, priorities, settings] = await Promise.all([
    listStatuses(orgId),
    listVocabulary(orgId, "lead_source"),
    listVocabulary(orgId, "lead_priority"),
    getSettings(orgId),
  ]);

  const fallbackStatus = options.defaults.status ?? (await defaultStatusKey(orgId));
  const fallbackSource = options.defaults.source;
  if (!fallbackSource) {
    throw new ApiError(400, "Choose a source to fall back on for rows that don't carry one");
  }
  if (!resolveKey(sources, fallbackSource)) {
    throw new ApiError(400, "That fallback source is not one of this organization's sources");
  }

  // Validate the defaults once rather than per row.
  if (options.defaults.project) {
    const ok = await Project.exists({ _id: options.defaults.project, organization: orgId });
    if (!ok) throw new ApiError(400, "That project does not exist in this organization");
  }
  let owner: { _id: Types.ObjectId; firstName: string; lastName?: string | null } | null = null;
  if (options.defaults.assignedTo) {
    owner = await User.findOne({
      _id: options.defaults.assignedTo,
      organization: orgId,
      status: { $ne: "disabled" },
    })
      .select("firstName lastName")
      .lean();
    if (!owner) throw new ApiError(400, "That owner is not an active user in this organization");
  }

  /** Column index -> field. Keys arrive as strings over JSON. */
  const mapping = new Map<number, ImportField>();
  for (const [index, field] of Object.entries(options.mapping)) {
    if (field) mapping.set(Number(index), field);
  }
  if (![...mapping.values()].includes("phone")) {
    throw new ApiError(400, "Map one column to Phone — a lead without a number cannot be worked");
  }
  if (![...mapping.values()].includes("firstName")) {
    throw new ApiError(400, "Map one column to Name");
  }

  const duplicateWindow =
    settings.duplicateWindowDays > 0
      ? new Date(Date.now() - settings.duplicateWindowDays * 86_400_000)
      : null;

  const failed: RowIssue[] = [];
  const duplicates: RowIssue[] = [];
  const sample: Array<Record<string, unknown>> = [];
  const pending: Array<Record<string, unknown>> = [];

  /*
   * Numbers seen earlier in this same file. Without it, a spreadsheet listing the same
   * enquiry twice imports it twice — the database check cannot catch a duplicate against a
   * row that has not been written yet.
   */
  const seenPhones = new Set<string>();
  const seenEmails = new Set<string>();

  for (let i = 0; i < body.length; i += 1) {
    const cells = body[i];
    const line = i + 2; // +1 for the header, +1 because people count from one
    const value = (field: ImportField): string | undefined => {
      for (const [index, mapped] of mapping) {
        if (mapped === field) return cells[index]?.trim() || undefined;
      }
      return undefined;
    };

    const rawName = value("firstName") ?? "";
    const phone = (value("phone") ?? "").replace(/[^\d+]/g, "");
    const email = value("email")?.toLowerCase();

    const named = splitName(rawName);
    const firstName = named.firstName;
    const lastName = value("lastName") ?? named.lastName;

    const issue = (reason: string): RowIssue => ({ line, name: rawName || "(no name)", phone, reason });

    if (!firstName) {
      failed.push(issue("No name"));
      continue;
    }
    if (phone.replace(/\D/g, "").length < 6) {
      failed.push(issue(phone ? `"${phone}" is not a usable phone number` : "No phone number"));
      continue;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      failed.push(issue(`"${email}" is not a valid email`));
      continue;
    }

    const source = resolveKey(sources, value("source")) ?? fallbackSource;
    const status = resolveKey(statuses, value("status")) ?? fallbackStatus;
    const priority = resolveKey(priorities, value("priority")) ?? options.defaults.priority ?? "medium";

    // Recorded before any skip decision: a row that is skipped still "claims" its number,
    // so a second copy of the same person later in the file is caught too. Without this a
    // file listing an existing customer twice imports one fresh copy of them.
    const alreadySeen = seenPhones.has(phone) || (email ? seenEmails.has(email) : false);
    seenPhones.add(phone);
    if (email) seenEmails.add(email);

    if (alreadySeen) {
      duplicates.push(issue("Appears more than once in this file"));
      continue;
    }

    if (options.skipDuplicates) {
      const or: Record<string, unknown>[] = [{ phone }];
      if (email) or.push({ email });
      const existing = await Lead.findOne({
        organization: new Types.ObjectId(orgId),
        ...(duplicateWindow ? { createdAt: { $gte: duplicateWindow } } : {}),
        $or: or,
      })
        .select("_id firstName")
        .lean();
      if (existing) {
        duplicates.push(issue("Already in the CRM"));
        continue;
      }
    }

    const budgetMin = toNumber(value("budgetMin"));
    const budgetMax = toNumber(value("budgetMax"));
    const tags = value("tags")
      ?.split(/[;,|]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 20);

    const doc: Record<string, unknown> = {
      organization: new Types.ObjectId(orgId),
      firstName,
      lastName,
      phone,
      alternatePhone: value("alternatePhone"),
      email,
      source,
      sourceDetail: value("sourceDetail"),
      status,
      priority,
      ...(budgetMin || budgetMax ? { budget: { min: budgetMin, max: budgetMax } } : {}),
      notes: value("notes"),
      ...(tags?.length ? { tags } : {}),
      project: options.defaults.project ? new Types.ObjectId(options.defaults.project) : null,
      assignedTo: owner ? owner._id : null,
      createdBy: new Types.ObjectId(performedBy),
    };

    if (sample.length < 5) {
      sample.push({
        line,
        name: `${firstName} ${lastName ?? ""}`.trim(),
        phone,
        email: email ?? "",
        source: sources.find((s) => s.key === source)?.label ?? source,
        status: statuses.find((s) => s.key === status)?.label ?? status,
      });
    }
    pending.push(doc);
  }

  if (options.dryRun) {
    return {
      totalRows: body.length,
      created: pending.length,
      duplicates,
      failed,
      sample,
      dryRun: true,
    };
  }

  let created = 0;
  if (pending.length > 0) {
    const inserted = await Lead.insertMany(pending, { ordered: false });
    created = inserted.length;

    await LeadActivity.insertMany(
      inserted.map((lead) => ({
        lead: lead._id,
        type: "note",
        title: "Imported from a file",
        description: `Source: ${lead.source}`,
        performedBy,
      }))
    );

    // Imported leads that landed on somebody open a span like any other, so the ownership
    // history does not start blank for a whole batch of leads.
    if (owner) {
      await applyOwnershipChange({
        orgId,
        performedBy,
        targets: inserted.map((lead) => ({ _id: lead._id, assignedTo: null })),
        toUser: owner._id,
        toUserName: personName(owner),
        type: "initial",
        reason: "Imported from a file",
        batch: new Types.ObjectId(),
      });
    }
  }

  return { totalRows: body.length, created, duplicates, failed, sample, dryRun: false };
}
