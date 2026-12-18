import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { Project } from "../../models/Project";
import { Property } from "../../models/Property";
import { listStatuses } from "../leadStatus/leadStatus.service";
import { listVocabulary } from "../vocabulary/vocabulary.service";
import { fillMonths, monthWindowStart } from "./monthly";
import { projectReportQuerySchema } from "./report.validation";

type Id = Types.ObjectId;

export interface ProjectRow {
  projectId: string;
  name: string;
  city: string | null;
  status: string;
  units: number;
  available: number;
  /** Reserved, booked or sold — whatever the org has flagged as holding a buyer. */
  held: number;
  /** Held inside the report window, which is the number that means "sold this period". */
  heldInWindow: number;
  value: number;
  leads: number;
  /** Units held as a share of the stock that exists. */
  soldThrough: number;
}

export interface BookingRow {
  propertyId: string;
  date: string | null;
  unitNumber: string;
  block: string | null;
  tower: string | null;
  project: string;
  propertyType: string;
  status: string;
  statusLabel: string;
  buyer: string | null;
  buyerId: string | null;
  value: number | null;
  soldBy: string | null;
}

export interface ProjectReport {
  window: { from: string | null; to: string | null };
  totals: {
    projects: number;
    units: number;
    available: number;
    held: number;
    heldInWindow: number;
    valueInWindow: number;
    leads: number;
  };
  projects: ProjectRow[];
  /** The date-wise list of what was booked, newest first. */
  bookings: BookingRow[];
  monthly: Array<{ month: string; bookings: number; value: number }>;
}

/** How many rows the date-wise table ships. Past this it is an export, not a table. */
const BOOKING_LIMIT = 500;

/**
 * What a unit sold for. The agreed figure when there is one — that is the real number — and
 * otherwise the bottom of the asking band, matching how inventory value is totalled
 * everywhere else rather than inventing a second definition of the same word.
 */
const soldValueExpr = {
  $ifNull: ["$booking.agreementValue", { $ifNull: ["$priceRange.min", "$totalPrice"] }],
};

/**
 * When the sale happened. `booking.bookedAt` is what the salesperson typed; `statusChangedAt`
 * is when the unit actually moved into a holding status. The typed date wins because a unit
 * is often entered days after the cheque, but the fallback means a unit booked before the
 * booking form existed still lands on the timeline instead of vanishing from it.
 */
const soldAtExpr = { $ifNull: ["$booking.bookedAt", "$statusChangedAt"] };

export async function projectReport(
  orgId: string,
  query: z.infer<typeof projectReportQuerySchema>
): Promise<ProjectReport> {
  const org = new Types.ObjectId(orgId);

  const [statuses, propertyStatuses] = await Promise.all([
    listStatuses(orgId),
    listVocabulary(orgId, "property_status"),
  ]);

  /*
   * Which statuses count as a sale is the organization's own call — some capture at
   * "Reserved", others only once money has moved — so it is read off the `requiresBuyer`
   * flag rather than a hardcoded list of keys that a renamed status would silently break.
   */
  const heldKeys = propertyStatuses.filter((entry) => entry.requiresBuyer).map((entry) => entry.key);
  const statusLabel = new Map(propertyStatuses.map((entry) => [entry.key, entry.label]));
  const wonKeys = statuses.filter((s) => s.stage === "won").map((s) => s.key);

  const liveUnits: Record<string, unknown> = { organization: org, isActive: true };
  if (query.project) liveUnits.project = new Types.ObjectId(query.project);

  /** The window applies to when a unit was sold, never to when it was created. */
  const soldWindow: Record<string, unknown> = {};
  if (query.from || query.to) {
    soldWindow.soldAt = {
      ...(query.from ? { $gte: query.from } : {}),
      ...(query.to ? { $lte: query.to } : {}),
    };
  }

  const heldMatch = { ...liveUnits, status: { $in: heldKeys } };

  const [stock, soldInWindow, leadCounts, bookingDocs, monthlyRaw, projects] = await Promise.all([
    // Stock as it stands: the denominator, and never windowed — "40 of 120 sold" is a
    // statement about the tower, not about the quarter.
    Property.aggregate<{ _id: Id | null; units: number; held: number }>([
      { $match: liveUnits },
      {
        $group: {
          _id: "$project",
          units: { $sum: 1 },
          held: { $sum: { $cond: [{ $in: ["$status", heldKeys] }, 1, 0] } },
        },
      },
    ]),

    Property.aggregate<{ _id: Id | null; count: number; value: number }>([
      { $match: heldMatch },
      { $addFields: { soldAt: soldAtExpr } },
      ...(Object.keys(soldWindow).length > 0 ? [{ $match: soldWindow }] : []),
      { $group: { _id: "$project", count: { $sum: 1 }, value: { $sum: soldValueExpr } } },
    ]),

    Lead.aggregate<{ _id: Id | null; count: number; won: number }>([
      {
        $match: {
          organization: org,
          ...(query.project ? { project: new Types.ObjectId(query.project) } : {}),
        },
      },
      {
        $group: {
          _id: "$project",
          count: { $sum: 1 },
          won: { $sum: { $cond: [{ $in: ["$status", wonKeys] }, 1, 0] } },
        },
      },
    ]),

    // The date-wise list itself.
    Property.aggregate<Record<string, unknown>>([
      { $match: heldMatch },
      { $addFields: { soldAt: soldAtExpr, soldValue: soldValueExpr } },
      ...(Object.keys(soldWindow).length > 0 ? [{ $match: soldWindow }] : []),
      { $sort: { soldAt: -1 } },
      { $limit: BOOKING_LIMIT },
      { $lookup: { from: "projects", localField: "project", foreignField: "_id", as: "projectDoc" } },
      { $lookup: { from: "towers", localField: "tower", foreignField: "_id", as: "towerDoc" } },
      { $lookup: { from: "customers", localField: "buyer", foreignField: "_id", as: "buyerDoc" } },
      { $lookup: { from: "users", localField: "booking.soldBy", foreignField: "_id", as: "soldByDoc" } },
    ]),

    // The comparison strip: its own window, always the last N months.
    Property.aggregate<{ _id: string; bookings: number; value: number }>([
      { $match: heldMatch },
      { $addFields: { soldAt: soldAtExpr } },
      { $match: { soldAt: { $gte: monthWindowStart(query.months) } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$soldAt" } },
          bookings: { $sum: 1 },
          value: { $sum: soldValueExpr },
        },
      },
    ]),

    Project.find({
      organization: org,
      ...(query.project ? { _id: new Types.ObjectId(query.project) } : {}),
    })
      .select("name city status")
      .lean<Array<{ _id: Id; name: string; city?: string; status: string }>>(),
  ]);

  const stockOf = new Map(stock.map((row) => [String(row._id), row]));
  const soldOf = new Map(soldInWindow.map((row) => [String(row._id), row]));
  const leadsOf = new Map(leadCounts.map((row) => [String(row._id), row]));

  const rows: ProjectRow[] = projects
    .map((project) => {
      const id = String(project._id);
      const units = stockOf.get(id)?.units ?? 0;
      const held = stockOf.get(id)?.held ?? 0;
      return {
        projectId: id,
        name: project.name,
        city: project.city ?? null,
        status: project.status,
        units,
        available: units - held,
        held,
        heldInWindow: soldOf.get(id)?.count ?? 0,
        value: soldOf.get(id)?.value ?? 0,
        leads: leadsOf.get(id)?.count ?? 0,
        // Zero units is not zero percent sold, it is a project with nothing loaded yet.
        soldThrough: units > 0 ? Math.round((held / units) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.heldInWindow - a.heldInWindow || b.held - a.held);

  const name = (doc: unknown): string | null => {
    const list = doc as Array<{ name?: string; firstName?: string; lastName?: string }> | undefined;
    const first = list?.[0];
    if (!first) return null;
    if (first.name) return first.name;
    return `${first.firstName ?? ""} ${first.lastName ?? ""}`.trim() || null;
  };

  const bookings: BookingRow[] = bookingDocs.map((doc) => {
    const buyerDoc = (doc.buyerDoc as Array<{ _id: Id }> | undefined)?.[0];
    const key = String(doc.status ?? "");
    return {
      propertyId: String(doc._id),
      date: doc.soldAt ? new Date(doc.soldAt as string).toISOString() : null,
      unitNumber: String(doc.unitNumber ?? ""),
      block: (doc.block as string | null) ?? null,
      tower: name(doc.towerDoc),
      project: name(doc.projectDoc) ?? "—",
      propertyType: String(doc.propertyType ?? ""),
      status: key,
      statusLabel: statusLabel.get(key) ?? key,
      buyer: name(doc.buyerDoc),
      buyerId: buyerDoc ? String(buyerDoc._id) : null,
      value: typeof doc.soldValue === "number" ? doc.soldValue : null,
      soldBy: name(doc.soldByDoc),
    };
  });

  const totals = rows.reduce(
    (sum, row) => ({
      projects: sum.projects + 1,
      units: sum.units + row.units,
      available: sum.available + row.available,
      held: sum.held + row.held,
      heldInWindow: sum.heldInWindow + row.heldInWindow,
      valueInWindow: sum.valueInWindow + row.value,
      leads: sum.leads + row.leads,
    }),
    { projects: 0, units: 0, available: 0, held: 0, heldInWindow: 0, valueInWindow: 0, leads: 0 }
  );

  return {
    window: {
      from: query.from ? query.from.toISOString() : null,
      to: query.to ? query.to.toISOString() : null,
    },
    totals,
    projects: rows,
    bookings,
    monthly: fillMonths(
      query.months,
      monthlyRaw.map((row) => ({ month: row._id, bookings: row.bookings, value: row.value })),
      { bookings: 0, value: 0 }
    ),
  };
}
