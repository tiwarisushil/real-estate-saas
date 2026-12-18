import { ApiError } from "../../utils/ApiError";

/** Hard ceiling on one bulk run. Big enough for a whole tower, small enough to stay a single write. */
export const MAX_BULK_UNITS = 500;

interface ParsedUnit {
  prefix: string;
  number: number;
  /** Digit count in the source token, so "A-005" keeps its padding as it counts up. */
  width: number;
  suffix: string;
}

/**
 * Splits a unit number into prefix + trailing number + suffix. `\D*` on the tail forces the
 * regex to back off to the *last* run of digits, so "B2-101" parses as "B2-" + 101 rather
 * than "B" + 2 + "-101".
 */
export function parseUnitNumber(token: string): ParsedUnit {
  const match = /^(.*?)(\d+)(\D*)$/.exec(token.trim());
  if (!match) {
    throw new ApiError(400, `"${token}" has no number in it — bulk numbering needs one, like A-501`);
  }
  const [, prefix, digits, suffix] = match;
  return { prefix, number: Number(digits), width: digits.length, suffix };
}

export interface ExpandOptions {
  startUnit: string;
  endUnit: string;
  step?: number;
  skipNumbers?: number[];
  deriveFloor?: boolean;
  unitDigits?: number;
}

export interface GeneratedUnit {
  unitNumber: string;
  floor: number | null;
}

/**
 * Turns "A-501" → "A-512" into every unit number between them. The prefix and suffix come
 * from `startUnit` and must match `endUnit`, so a typo produces a clear error instead of a
 * few hundred wrongly-named units.
 */
export function expandUnitRange(opts: ExpandOptions): GeneratedUnit[] {
  const start = parseUnitNumber(opts.startUnit);
  const end = parseUnitNumber(opts.endUnit);

  if (start.prefix.toLowerCase() !== end.prefix.toLowerCase()) {
    throw new ApiError(
      400,
      `First and last unit must share a prefix — got "${start.prefix}" and "${end.prefix}"`
    );
  }
  if (start.suffix.toLowerCase() !== end.suffix.toLowerCase()) {
    throw new ApiError(
      400,
      `First and last unit must share a suffix — got "${start.suffix || "none"}" and "${end.suffix || "none"}"`
    );
  }
  if (end.number < start.number) {
    throw new ApiError(400, "The last unit number must be greater than or equal to the first");
  }

  const step = opts.step ?? 1;
  const skip = new Set(opts.skipNumbers ?? []);
  const unitDigits = opts.unitDigits ?? 2;
  const width = Math.max(start.width, end.width);

  const units: GeneratedUnit[] = [];
  for (let n = start.number; n <= end.number; n += step) {
    if (skip.has(n)) continue;
    if (units.length >= MAX_BULK_UNITS) {
      throw new ApiError(
        400,
        `That range makes more than ${MAX_BULK_UNITS} units. Split it into smaller runs.`
      );
    }
    units.push({
      unitNumber: `${start.prefix}${String(n).padStart(width, "0")}${start.suffix}`,
      floor: opts.deriveFloor ? floorFromNumber(n, width, unitDigits) : null,
    });
  }

  if (units.length === 0) {
    throw new ApiError(400, "That range produces no units — check the step and skipped numbers");
  }
  return units;
}

/**
 * Floor implied by a unit number under the usual Indian convention: the trailing
 * `unitDigits` identify the unit on the floor, everything before it is the floor.
 * "1204" with 2 unit digits is floor 12; "04" is floor 0 (ground).
 */
function floorFromNumber(n: number, width: number, unitDigits: number): number {
  const padded = String(n).padStart(width, "0");
  if (padded.length <= unitDigits) return 0;
  return Number(padded.slice(0, padded.length - unitDigits));
}
