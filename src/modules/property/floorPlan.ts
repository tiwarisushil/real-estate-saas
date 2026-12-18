import { ApiError } from "../../utils/ApiError";

/**
 * Laying out a tower from its floor mix.
 *
 * A builder describes a tower as "eleven units a floor — five 1BHK, four 2BHK, two 3BHK,
 * floors 1 to 20", and until now the only way to enter that was one bulk run per unit type
 * per floor: sixty runs for a twenty-floor tower, re-typing the same three mixes each time.
 * It also could not express a floor whose types are interleaved rather than sitting in
 * contiguous number blocks.
 *
 * This takes the description as given: a mix, and a range of floors to stamp it across.
 */

/** One unit is one row, so the ceiling is a real write size. Inserted in batches. */
export const MAX_PLAN_UNITS = 2000;

/** How many units a single floor may hold — a guard against a mistyped count. */
const MAX_PER_FLOOR = 60;

export interface MixEntry {
  count: number;
  [attribute: string]: unknown;
}

export interface FloorRange {
  from: number;
  to: number;
  /** Floors to leave out entirely — 13 in most Indian towers. */
  skip?: number[];
}

export interface Numbering {
  prefix?: string;
  suffix?: string;
  /** Digits for the position within the floor: 2 gives 501, 3 gives 5001. */
  unitDigits?: number;
  /** Position the first unit on each floor takes. Usually 1. */
  startAt?: number;
  /** Positions nobody wants — 4 and 13 come up constantly. */
  skipPositions?: number[];
  /**
   * What stands in for a floor number in the unit number. Ground floors are almost never
   * "0" on the door: `{ "0": "G" }` turns floor 0 into G01, G02.
   */
  floorLabels?: Record<string, string>;
}

export interface PlannedUnit {
  unitNumber: string;
  floor: number;
  /** Which mix entry produced it, so the preview can colour the grid by type. */
  mixIndex: number;
}

export interface FloorPlanOptions {
  floors: FloorRange;
  numbering?: Numbering;
  mix: MixEntry[];
}

/** Floors the plan covers, in order, with the skipped ones removed. */
export function floorsIn(range: FloorRange): number[] {
  if (range.to < range.from) {
    throw new ApiError(400, "The last floor must be the same as or above the first");
  }
  const skip = new Set(range.skip ?? []);
  const floors: number[] = [];
  for (let floor = range.from; floor <= range.to; floor += 1) {
    if (!skip.has(floor)) floors.push(floor);
  }
  if (floors.length === 0) {
    throw new ApiError(400, "Every floor in that range is skipped");
  }
  return floors;
}

/** Positions on one floor, honouring the start offset and any skipped positions. */
function positionsFor(unitsPerFloor: number, numbering: Numbering): number[] {
  const startAt = numbering.startAt ?? 1;
  const skip = new Set(numbering.skipPositions ?? []);
  const positions: number[] = [];
  // Skipped positions are stepped over, not counted, so eleven units always means eleven
  // units however many numbers are avoided on the way.
  for (let n = startAt; positions.length < unitsPerFloor; n += 1) {
    if (!skip.has(n)) positions.push(n);
    if (n > startAt + unitsPerFloor + skip.size + 200) {
      throw new ApiError(400, "Could not number that floor — check the skipped positions");
    }
  }
  return positions;
}

function floorToken(floor: number, numbering: Numbering): string {
  const label = numbering.floorLabels?.[String(floor)];
  if (label) return label;
  if (floor < 0) {
    // A minus sign in a door number is nobody's convention, so this asks rather than guesses.
    throw new ApiError(
      400,
      `Floor ${floor} needs a label of its own — give basements something like "B1" under floor labels`
    );
  }
  return String(floor);
}

/**
 * Expands a mix across a range of floors into every unit it implies.
 *
 * Positions are filled in mix order, so a floor of five 1BHK then four 2BHK numbers the
 * 1BHKs 501–505 and the 2BHKs 506–509 — the order the mix is written in is the order the
 * units run along the corridor.
 */
export function expandFloorPlan(opts: FloorPlanOptions): PlannedUnit[] {
  const numbering = opts.numbering ?? {};
  const prefix = numbering.prefix ?? "";
  const suffix = numbering.suffix ?? "";
  const unitDigits = numbering.unitDigits ?? 2;

  if (opts.mix.length === 0) {
    throw new ApiError(400, "Add at least one unit type to the floor mix");
  }

  const unitsPerFloor = opts.mix.reduce((sum, entry) => sum + entry.count, 0);
  if (unitsPerFloor === 0) {
    throw new ApiError(400, "The floor mix adds up to no units");
  }
  if (unitsPerFloor > MAX_PER_FLOOR) {
    throw new ApiError(400, `${unitsPerFloor} units on one floor looks like a typo — the cap is ${MAX_PER_FLOOR}`);
  }

  const floors = floorsIn(opts.floors);
  const total = floors.length * unitsPerFloor;
  if (total > MAX_PLAN_UNITS) {
    throw new ApiError(
      400,
      `That plan makes ${total} units, over the ${MAX_PLAN_UNITS} limit. Lay out the tower in two runs of floors.`
    );
  }

  const positions = positionsFor(unitsPerFloor, numbering);
  const widest = positions[positions.length - 1];
  if (String(widest).length > unitDigits) {
    throw new ApiError(
      400,
      `Position ${widest} needs ${String(widest).length} digits but the numbering allows ${unitDigits}`
    );
  }

  // Which mix entry each position belongs to, worked out once and reused per floor.
  const owners: number[] = [];
  opts.mix.forEach((entry, index) => {
    for (let i = 0; i < entry.count; i += 1) owners.push(index);
  });

  const units: PlannedUnit[] = [];
  for (const floor of floors) {
    const token = floorToken(floor, numbering);
    positions.forEach((position, index) => {
      units.push({
        unitNumber: `${prefix}${token}${String(position).padStart(unitDigits, "0")}${suffix}`,
        floor,
        mixIndex: owners[index],
      });
    });
  }

  // Two floors can only collide through a label that duplicates another floor's token.
  const seen = new Set<string>();
  for (const unit of units) {
    if (seen.has(unit.unitNumber)) {
      throw new ApiError(
        400,
        `This plan makes "${unit.unitNumber}" twice — check the floor labels for a duplicate`
      );
    }
    seen.add(unit.unitNumber);
  }

  return units;
}
