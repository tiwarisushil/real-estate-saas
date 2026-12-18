import { Types } from "mongoose";
import { z } from "zod";
import { Customer } from "../../models/Customer";
import { Project } from "../../models/Project";
import { Property } from "../../models/Property";
import { PropertyActivity } from "../../models/PropertyActivity";
import { Tower } from "../../models/Tower";
import { ApiError } from "../../utils/ApiError";
import { activeKeys, assertAllowed, listVocabulary } from "../vocabulary/vocabulary.service";
import { expandUnitRange } from "./unitRange";
import { expandFloorPlan, floorsIn, type PlannedUnit } from "./floorPlan";
import {
  bulkCreateSchema,
  changeStatusSchema,
  floorPlanSchema,
  createPropertySchema,
  listPropertiesQuerySchema,
  softDeleteSchema,
  updatePropertySchema,
} from "./property.validation";

/**
 * What a unit is worth, for roll-ups. Units are priced as a range now; `totalPrice` is the
 * single figure older records carry, so value maths falls back to it rather than reading 0.
 */
export const unitValueExpr = { $ifNull: ["$priceRange.min", "$totalPrice"] };

/** Only live units belong in listings, counts and totals. */
export const LIVE = { isActive: true } as const;

async function assertProjectInOrg(orgId: string, projectId: string) {
  const exists = await Project.exists({ _id: projectId, organization: orgId });
  if (!exists) {
    throw new ApiError(400, "Project does not exist in this organization");
  }
}

/** Keeps the denormalised unit counters on Tower and Project in step with reality. */
async function refreshUnitCounts(projectId: Types.ObjectId | string, towerId?: Types.ObjectId | string | null) {
  const projectTotal = await Property.countDocuments({ project: projectId, ...LIVE });
  await Project.updateOne({ _id: projectId }, { $set: { totalUnits: projectTotal } });
  if (towerId) {
    const towerTotal = await Property.countDocuments({ tower: towerId, ...LIVE });
    await Tower.updateOne({ _id: towerId }, { $set: { totalUnits: towerTotal } });
  }
}

interface ActivityInput {
  type: "status_change" | "buyer_assigned" | "buyer_cleared" | "note" | "created" | "deleted" | "restored";
  title: string;
  note?: string;
  metadata?: Record<string, unknown>;
}

function logActivity(orgId: string, propertyId: Types.ObjectId | string, userId: string, input: ActivityInput) {
  return PropertyActivity.create({
    organization: orgId,
    property: propertyId,
    performedBy: userId,
    ...input,
  });
}

/** Blank strings from the form mean "not set", not an empty id. */
function optionalId(value: string | null | undefined): Types.ObjectId | null {
  return value ? new Types.ObjectId(value) : null;
}

/**
 * A unit may sit under a tower, under a bare block (plots and villas have no tower), or
 * neither. When a tower is chosen its block wins, so the two can never disagree.
 */
async function resolvePlacement(
  projectId: Types.ObjectId | string,
  towerId: string | null | undefined,
  block: string | null | undefined
): Promise<{ tower: Types.ObjectId | null; block: string | null }> {
  if (!towerId) return { tower: null, block: block?.trim() || null };

  const tower = await Tower.findOne({ _id: towerId, project: projectId }).lean();
  if (!tower) {
    throw new ApiError(400, "Tower does not belong to this project");
  }
  return { tower: tower._id, block: tower.block ?? block?.trim() ?? null };
}

export async function listProperties(orgId: string, query: z.infer<typeof listPropertiesQuerySchema>) {
  const filter: Record<string, unknown> = { organization: orgId, isActive: !query.deletedOnly };
  if (query.project) filter.project = query.project;
  if (query.tower) filter.tower = query.tower;
  if (query.block) filter.block = query.block;
  if (query.status) filter.status = query.status;
  if (query.propertyType) filter.propertyType = query.propertyType;
  if (query.bedrooms !== undefined) filter.bedrooms = query.bedrooms;
  if (query.buyer) filter.buyer = query.buyer;

  // A unit matches a price filter when its asking band overlaps the window, not when a
  // single figure falls inside it — otherwise a 60-70L unit is invisible to a "max 65L" search.
  const and: unknown[] = [];
  if (query.minPrice !== undefined) {
    and.push({
      $or: [
        { "priceRange.max": { $gte: query.minPrice } },
        { "priceRange.max": null, totalPrice: { $gte: query.minPrice } },
      ],
    });
  }
  if (query.maxPrice !== undefined) {
    and.push({
      $or: [
        { "priceRange.min": { $lte: query.maxPrice } },
        { "priceRange.min": null, totalPrice: { $lte: query.maxPrice } },
      ],
    });
  }
  /*
   * Booked inside a window.
   *
   * The date lives in two places: `booking.bookedAt` is what the salesperson typed, and
   * `statusChangedAt` is when the unit actually moved. The typed one wins, with the other as
   * a fallback so a unit booked before that form existed is still findable — the same rule
   * the sales report uses, expressed as an `$or` because a plain find has no `$ifNull`.
   *
   * The catch, and the reason the status narrowing below is not optional: an *available* unit
   * that went blocked -> available last week also has a `statusChangedAt` inside the window.
   * Without restricting to buyer-holding statuses the fallback would report it as a booking.
   */
  if (query.bookedFrom || query.bookedTo) {
    const range = {
      ...(query.bookedFrom ? { $gte: query.bookedFrom } : {}),
      ...(query.bookedTo ? { $lte: query.bookedTo } : {}),
    };
    and.push({
      $or: [
        { "booking.bookedAt": range },
        // `null` matches a missing field too, so this is "no typed date" either way.
        { "booking.bookedAt": null, statusChangedAt: range },
      ],
    });

    const held = (await listVocabulary(orgId, "property_status"))
      .filter((entry) => entry.requiresBuyer)
      .map((entry) => entry.key);

    // Intersected rather than overwritten: asking for available units booked in September is
    // a contradiction, and the honest answer is nothing, not every available unit.
    filter.status = { $in: query.status ? held.filter((key) => key === query.status) : held };
  }

  if (and.length > 0) filter.$and = and;

  if (query.search) {
    filter.unitNumber = { $regex: query.search, $options: "i" };
  }

  const skip = (query.page - 1) * query.limit;
  const [properties, total] = await Promise.all([
    Property.find(filter)
      .populate("project", "name slug")
      .populate("tower", "name block")
      .populate("buyer", "firstName lastName phone email")
      .sort({ unitNumber: 1 })
      .skip(skip)
      .limit(query.limit)
      .lean(),
    Property.countDocuments(filter),
  ]);

  return {
    properties,
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

export async function getPropertyById(orgId: string, id: string) {
  const property = await Property.findOne({ _id: id, organization: orgId })
    .populate("project", "name slug city")
    .populate("tower", "name block totalFloors")
    .populate("buyer", "firstName lastName phone email kycStatus")
    .populate("booking.soldBy", "firstName lastName")
    .lean();
  if (!property) {
    throw new ApiError(404, "Property not found");
  }
  return property;
}

/** Newest first. Small enough per unit that a cap of 100 is generous. */
export async function listActivity(orgId: string, propertyId: string) {
  const exists = await Property.exists({ _id: propertyId, organization: orgId });
  if (!exists) {
    throw new ApiError(404, "Property not found");
  }
  return PropertyActivity.find({ property: propertyId, organization: orgId })
    .populate("performedBy", "firstName lastName")
    .populate("metadata.buyer", "firstName lastName")
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
}

async function assertUnitNumberFree(
  projectId: Types.ObjectId | string,
  unitNumber: string,
  excludeId?: Types.ObjectId
) {
  const duplicate = await Property.findOne({
    project: projectId,
    unitNumber,
    ...LIVE,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  });
  if (duplicate) {
    throw new ApiError(409, `Unit ${unitNumber} already exists in this project`);
  }
}


/**
 * The organization's `unit_feature` list as a key -> position map.
 *
 * Position matters: features are stored in the order the org arranged their list, not the
 * order a form happened to send them in, so two units with identical features always read
 * identically on the row instead of looking like they differ.
 */
async function featureOrder(orgId: string): Promise<Map<string, number>> {
  const allowed = await activeKeys(orgId, "unit_feature");
  return new Map(allowed.map((key, index) => [key, index]));
}

/** Rejects anything not on the list, then dedupes and orders what is left. */
function applyFeatureOrder(order: Map<string, number>, keys: string[]): string[] {
  const unique = [...new Set(keys)];
  const unknown = unique.filter((key) => !order.has(key));
  if (unknown.length > 0) {
    throw new ApiError(400, `Not a configured unit feature for this organization: ${unknown.join(", ")}`);
  }
  return unique.sort((a, b) => order.get(a)! - order.get(b)!);
}

/**
 * `undefined` in, `undefined` out: a partial update that never mentions features must leave
 * the ones already on the unit alone. An empty array is a real instruction to clear them.
 */
async function normaliseFeatures(orgId: string, keys?: string[]): Promise<string[] | undefined> {
  if (keys === undefined) return undefined;
  if (keys.length === 0) return [];
  return applyFeatureOrder(await featureOrder(orgId), keys);
}

/**
 * The same, for every row of a floor-plan mix at once.
 *
 * One fetch for the whole plan rather than one per row — and doing it here means a mistyped
 * key fails the preview, not the write of two thousand units.
 */
async function normaliseMixFeatures<T extends { features?: string[] }>(
  orgId: string,
  mix: T[]
): Promise<T[]> {
  if (!mix.some((row) => row.features !== undefined)) return mix;
  const order = await featureOrder(orgId);
  return mix.map((row) =>
    row.features === undefined
      ? row
      : { ...row, features: row.features.length ? applyFeatureOrder(order, row.features) : [] }
  );
}

export async function createProperty(orgId: string, userId: string, body: z.infer<typeof createPropertySchema>) {
  if (body.status) await assertAllowed(orgId, "property_status", body.status);
  await assertProjectInOrg(orgId, body.project);
  await assertUnitNumberFree(body.project, body.unitNumber);

  const { tower, block, ...rest } = body;
  const placement = await resolvePlacement(body.project, tower || null, block);
  const features = await normaliseFeatures(orgId, body.features);

  const property = await Property.create({
    ...rest,
    ...placement,
    ...(features ? { features } : {}),
    organization: orgId,
  });
  await refreshUnitCounts(body.project, placement.tower);
  await logActivity(orgId, property._id, userId, {
    type: "created",
    title: `Unit ${property.unitNumber} added`,
  });
  return property;
}

export async function updateProperty(
  orgId: string,
  userId: string,
  id: string,
  body: z.infer<typeof updatePropertySchema>
) {
  if (body.status) await assertAllowed(orgId, "property_status", body.status);
  const property = await Property.findOne({ _id: id, organization: orgId });
  if (!property) {
    throw new ApiError(404, "Property not found");
  }

  if (body.unitNumber && body.unitNumber !== property.unitNumber) {
    await assertUnitNumberFree(property.project, body.unitNumber, property._id);
  }

  const { tower, block, ...rest } = body;
  if (tower !== undefined || block !== undefined) {
    const placement = await resolvePlacement(
      property.project,
      tower !== undefined ? tower || null : (property.tower?.toString() ?? null),
      block !== undefined ? block : property.block
    );
    property.tower = placement.tower;
    property.block = placement.block;
  }

  const features = await normaliseFeatures(orgId, body.features);
  Object.assign(property, rest, features ? { features } : {});
  await property.save();
  await refreshUnitCounts(property.project, property.tower);
  await logActivity(orgId, property._id, userId, {
    type: "note",
    title: `Unit ${property.unitNumber} details updated`,
  });
  return getPropertyById(orgId, id);
}

/**
 * The one path a unit's status may change through. A note is mandatory, and a status the
 * org has flagged as buyer-holding ("Reserved", "Booked", "Sold" out of the box) cannot be
 * set without naming the buyer — that gap is what left booked units with nobody attached.
 */
export async function changeStatus(
  orgId: string,
  userId: string,
  id: string,
  body: z.infer<typeof changeStatusSchema>
) {
  const target = await assertAllowed(orgId, "property_status", body.status);
  const property = await Property.findOne({ _id: id, organization: orgId, ...LIVE });
  if (!property) {
    throw new ApiError(404, "Property not found");
  }

  const previousStatus = property.status;
  const previousBuyer = property.buyer ? String(property.buyer) : null;
  const buyerId = body.buyer ? optionalId(body.buyer) : null;

  if (buyerId) {
    const buyer = await Customer.findOne({ _id: buyerId, organization: orgId, ...LIVE });
    if (!buyer) {
      throw new ApiError(400, "That buyer does not exist in this organization");
    }
  }

  if (target.requiresBuyer && !(buyerId ?? property.buyer)) {
    throw new ApiError(400, `Moving a unit to "${target.label}" needs the buyer's details`);
  }

  property.status = body.status;
  property.statusNote = body.note;
  property.statusChangedAt = new Date();

  if (target.requiresBuyer) {
    if (buyerId) property.buyer = buyerId;
  } else if (property.buyer) {
    // Coming out of a buyer-holding status means the deal fell through — detach the buyer
    // rather than leaving an available unit still pointing at them.
    property.buyer = null;
  }

  if (body.booking) {
    property.booking = {
      bookedAt: body.booking.bookedAt ?? property.booking?.bookedAt ?? new Date(),
      bookingAmount: body.booking.bookingAmount ?? property.booking?.bookingAmount,
      agreementValue: body.booking.agreementValue ?? property.booking?.agreementValue,
      soldBy: body.booking.soldBy ? optionalId(body.booking.soldBy) : (property.booking?.soldBy ?? null),
    };
  }

  await property.save();

  await logActivity(orgId, property._id, userId, {
    type: "status_change",
    title: `Status changed to ${target.label}`,
    note: body.note,
    metadata: {
      oldStatus: previousStatus,
      newStatus: body.status,
      buyer: property.buyer ?? undefined,
      bookingAmount: body.booking?.bookingAmount,
    },
  });

  const currentBuyer = property.buyer ? String(property.buyer) : null;
  if (currentBuyer && currentBuyer !== previousBuyer) {
    await logActivity(orgId, property._id, userId, {
      type: "buyer_assigned",
      title: "Buyer attached to this unit",
      metadata: { buyer: property.buyer },
    });
  } else if (!currentBuyer && previousBuyer) {
    await logActivity(orgId, property._id, userId, {
      type: "buyer_cleared",
      title: "Buyer released from this unit",
    });
  }

  return getPropertyById(orgId, id);
}

/**
 * Soft delete. The unit leaves every listing and roll-up but keeps its history, its buyer
 * link and its activity trail — a hard delete would silently rewrite past sales figures.
 */
export async function softDeleteProperty(
  orgId: string,
  userId: string,
  id: string,
  body: z.infer<typeof softDeleteSchema>
) {
  const property = await Property.findOne({ _id: id, organization: orgId });
  if (!property) {
    throw new ApiError(404, "Property not found");
  }
  if (!property.isActive) {
    throw new ApiError(409, "This unit is already in the recycle bin");
  }
  if (property.buyer) {
    throw new ApiError(
      409,
      "This unit has a buyer attached. Move it back to an available status first, then remove it."
    );
  }

  property.isActive = false;
  property.deletedAt = new Date();
  property.deletedBy = new Types.ObjectId(userId);
  property.deleteReason = body.reason;
  await property.save();

  await refreshUnitCounts(property.project, property.tower);
  await logActivity(orgId, property._id, userId, {
    type: "deleted",
    title: `Unit ${property.unitNumber} moved to the recycle bin`,
    note: body.reason,
  });
  return property;
}

export async function restoreProperty(orgId: string, userId: string, id: string) {
  const property = await Property.findOne({ _id: id, organization: orgId });
  if (!property) {
    throw new ApiError(404, "Property not found");
  }
  if (property.isActive) {
    throw new ApiError(409, "This unit is not deleted");
  }
  await assertUnitNumberFree(property.project, property.unitNumber, property._id);

  property.isActive = true;
  property.deletedAt = null;
  property.deletedBy = null;
  property.deleteReason = undefined;
  await property.save();

  await refreshUnitCounts(property.project, property.tower);
  await logActivity(orgId, property._id, userId, {
    type: "restored",
    title: `Unit ${property.unitNumber} restored`,
  });
  return property;
}

/** Shared by preview and create so what the user approves is exactly what gets written. */
async function planBulk(orgId: string, body: z.infer<typeof bulkCreateSchema>) {
  await assertProjectInOrg(orgId, body.project);
  if (body.status) await assertAllowed(orgId, "property_status", body.status);

  const placement = await resolvePlacement(body.project, body.tower || null, body.block);
  const generated = expandUnitRange(body);

  const taken = new Set(
    (
      await Property.find({
        project: body.project,
        unitNumber: { $in: generated.map((u) => u.unitNumber) },
        ...LIVE,
      })
        .select("unitNumber")
        .lean()
    ).map((p) => p.unitNumber)
  );

  return {
    placement,
    units: generated.map((u) => ({ ...u, conflict: taken.has(u.unitNumber) })),
  };
}

export async function bulkPreview(orgId: string, body: z.infer<typeof bulkCreateSchema>) {
  const { units } = await planBulk(orgId, body);
  const conflicts = units.filter((u) => u.conflict);
  return {
    total: units.length,
    creatable: units.length - conflicts.length,
    conflicts: conflicts.map((u) => u.unitNumber),
    // Enough to eyeball the numbering without shipping 500 rows to the browser.
    sample: units.slice(0, 60),
  };
}

/**
 * Generates every unit between a first and last unit number. Units that already exist are
 * skipped rather than failing the run, so re-running after adding a few by hand still works.
 */
export async function bulkCreate(orgId: string, userId: string, body: z.infer<typeof bulkCreateSchema>) {
  const { placement, units } = await planBulk(orgId, body);
  const creatable = units.filter((u) => !u.conflict);
  const features = await normaliseFeatures(orgId, body.features);

  if (creatable.length === 0) {
    throw new ApiError(409, "Every unit in that range already exists in this project");
  }

  const shared = {
    organization: orgId,
    project: body.project,
    ...placement,
    propertyType: body.propertyType,
    category: body.category,
    bedrooms: body.bedrooms,
    bathrooms: body.bathrooms,
    balconies: body.balconies,
    carpetArea: body.carpetArea,
    builtUpArea: body.builtUpArea,
    superBuiltUpArea: body.superBuiltUpArea,
    plotArea: body.plotArea,
    facing: body.facing,
    basePrice: body.basePrice,
    priceRange: body.priceRange,
    ...(features ? { features } : {}),
    ...(body.status ? { status: body.status } : {}),
  };

  const created = await Property.insertMany(
    creatable.map((unit) => ({
      ...shared,
      unitNumber: unit.unitNumber,
      // An explicit floor on the form applies to the whole run; otherwise use the one
      // derived from the unit number, which is null when derivation is off.
      floor: body.floor ?? unit.floor,
    }))
  );

  await refreshUnitCounts(body.project, placement.tower);
  await PropertyActivity.insertMany(
    created.map((property) => ({
      organization: orgId,
      property: property._id,
      performedBy: userId,
      type: "created",
      title: `Unit ${property.unitNumber} created in bulk (${body.startUnit} to ${body.endUnit})`,
    }))
  );

  return {
    created: created.length,
    skipped: units.length - creatable.length,
    firstUnit: creatable[0].unitNumber,
    lastUnit: creatable[creatable.length - 1].unitNumber,
  };
}

/* ------------------------------------------------------- tower floor plans */

/** Mongo caps a single insert; 500 at a time keeps a 2000-unit tower to four round trips. */
const INSERT_BATCH = 500;

/** Everything a mix row contributes to a unit, without the row's own bookkeeping fields. */
function attributesOf(entry: z.infer<typeof floorPlanSchema>["mix"][number]) {
  const { count: _count, label: _label, ...attributes } = entry;
  return attributes;
}

async function planFloors(orgId: string, body: z.infer<typeof floorPlanSchema>) {
  await assertProjectInOrg(orgId, body.project);
  if (body.status) await assertAllowed(orgId, "property_status", body.status);

  const placement = await resolvePlacement(body.project, body.tower, null);
  const mix = await normaliseMixFeatures(orgId, body.mix);
  const units = expandFloorPlan({ floors: body.floors, numbering: body.numbering, mix });

  /*
   * Conflicts are looked up across the whole project rather than the tower, because the
   * unique index is on (project, unitNumber) — two towers using the same numbering would
   * otherwise pass the preview and fail on the write.
   */
  const taken = new Set(
    (
      await Property.find({
        project: body.project,
        unitNumber: { $in: units.map((u) => u.unitNumber) },
        ...LIVE,
      })
        .select("unitNumber")
        .lean()
    ).map((p) => p.unitNumber)
  );

  return {
    placement,
    mix,
    floors: floorsIn(body.floors),
    unitsPerFloor: mix.reduce((sum, entry) => sum + entry.count, 0),
    units: units.map((u) => ({ ...u, conflict: taken.has(u.unitNumber) })),
  };
}

/**
 * What the plan would create, floor by floor, before anything is written.
 *
 * The grid is the point: a plan is hundreds of rows, and the only way to be sure the
 * numbering and the mix are right is to see them laid out the way the tower is.
 */
export async function floorPlanPreview(orgId: string, body: z.infer<typeof floorPlanSchema>) {
  const { floors, unitsPerFloor, units } = await planFloors(orgId, body);
  const conflicts = units.filter((u) => u.conflict);

  return {
    total: units.length,
    creatable: units.length - conflicts.length,
    unitsPerFloor,
    floorCount: floors.length,
    conflicts: conflicts.map((u) => u.unitNumber),
    /** Grouped as the tower is read — top floor first, the way a lift panel runs. */
    grid: [...floors].reverse().map((floor) => ({
      floor,
      units: units
        .filter((u) => u.floor === floor)
        .map((u) => ({
          unitNumber: u.unitNumber,
          mixIndex: u.mixIndex,
          label: body.mix[u.mixIndex].label,
          conflict: u.conflict,
        })),
    })),
  };
}

/**
 * Stamps the mix across the floors.
 *
 * Units that already exist are skipped rather than failing the run, so adding five floors to
 * a tower that already has fifteen is the same action as laying it out in the first place.
 */
export async function floorPlanCreate(
  orgId: string,
  userId: string,
  body: z.infer<typeof floorPlanSchema>
) {
  const { placement, mix, units, unitsPerFloor, floors } = await planFloors(orgId, body);
  const creatable = units.filter((u) => !u.conflict);

  if (creatable.length === 0) {
    throw new ApiError(409, "Every unit in that plan already exists in this project");
  }

  const shared = {
    organization: orgId,
    project: body.project,
    ...placement,
    ...(body.status ? { status: body.status } : {}),
  };

  const docs = creatable.map((unit: PlannedUnit) => ({
    ...shared,
    ...attributesOf(mix[unit.mixIndex]),
    unitNumber: unit.unitNumber,
    floor: unit.floor,
  }));

  const created: Array<{ _id: Types.ObjectId; unitNumber: string }> = [];
  for (let i = 0; i < docs.length; i += INSERT_BATCH) {
    const batch = await Property.insertMany(docs.slice(i, i + INSERT_BATCH));
    created.push(...batch.map((p) => ({ _id: p._id, unitNumber: p.unitNumber })));
  }

  await refreshUnitCounts(body.project, placement.tower);

  if (placement.tower) {
    const update: Record<string, unknown> = { unitsPerFloor };
    if (body.saveToTower) {
      // Kept so the next run — five more floors, or the tower next door — starts from what
      // was actually built rather than from memory.
      update.floorMix = mix;
      update.numbering = body.numbering;
    }
    await Tower.updateOne({ _id: placement.tower }, { $set: update });
  }

  for (let i = 0; i < created.length; i += INSERT_BATCH) {
    await PropertyActivity.insertMany(
      created.slice(i, i + INSERT_BATCH).map((property) => ({
        organization: orgId,
        property: property._id,
        performedBy: userId,
        type: "created",
        title: `Unit ${property.unitNumber} created from the floor plan (floors ${body.floors.from}-${body.floors.to})`,
      }))
    );
  }

  return {
    created: created.length,
    skipped: units.length - creatable.length,
    floorCount: floors.length,
    unitsPerFloor,
    firstUnit: creatable[0].unitNumber,
    lastUnit: creatable[creatable.length - 1].unitNumber,
  };
}

export async function inventorySummary(orgId: string, projectId?: string) {
  const match: Record<string, unknown> = { organization: new Types.ObjectId(orgId), ...LIVE };
  if (projectId) match.project = new Types.ObjectId(projectId);

  const [byStatus, byType] = await Promise.all([
    Property.aggregate([
      { $match: match },
      { $group: { _id: "$status", count: { $sum: 1 }, value: { $sum: unitValueExpr } } },
      { $sort: { count: -1 } },
    ]),
    Property.aggregate([
      { $match: match },
      { $group: { _id: "$propertyType", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
  ]);

  return {
    byStatus: byStatus.map((r) => ({ status: r._id, count: r.count, value: r.value ?? 0 })),
    byType: byType.map((r) => ({ propertyType: r._id, count: r.count })),
  };
}
