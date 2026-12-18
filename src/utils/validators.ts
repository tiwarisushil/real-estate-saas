import { Types } from "mongoose";
import { z } from "zod";

/**
 * Shared zod pieces. These exist because the same three shapes were being re-declared in
 * every module's validation file and drifting apart — `manager`, `block`, `lead` and
 * `tower` each accepted a slightly different set of "nothing here", and a cleared dropdown
 * would be rejected on some forms and accepted on others.
 */

export const objectId = z.string().refine((v) => Types.ObjectId.isValid(v), "Not a valid id");

/**
 * A reference that may be absent.
 *
 * A cleared antd `<Select>` hands back `undefined`, a form that explicitly nulls a field
 * sends `null`, and an untouched text input sends `""`. All three mean the same thing, so
 * all three are accepted — written as one refinement rather than a union so a genuine typo
 * reports "Not a valid id" instead of zod's uninformative "Invalid input".
 */
export const optionalId = z
  .union([z.string(), z.null(), z.undefined()])
  .refine((v) => v == null || v === "" || Types.ObjectId.isValid(v), "Not a valid id");

/** Free text that may arrive as null or "" from a cleared field. */
export function optionalText(max: number) {
  return z
    .union([z.string(), z.null(), z.undefined()])
    .refine((v) => v == null || v.trim().length <= max, `Must be ${max} characters or fewer`)
    .transform((v) => (v == null ? undefined : v.trim()));
}

/** A URL field that may be left empty. */
export function optionalUrl() {
  return z
    .union([z.string(), z.null(), z.undefined()])
    .refine(
      (v) => v == null || v === "" || z.string().url().safeParse(v).success,
      "Must be a full URL starting with http:// or https://"
    );
}

/** A number that may be left blank. A cleared antd `<InputNumber>` hands back `null`. */
export function optionalNumber({ min }: { min?: number } = {}) {
  return z
    .union([z.number(), z.null(), z.undefined()])
    .refine(
      (v) => v == null || (Number.isFinite(v) && (min === undefined || v >= min)),
      min === undefined ? "Must be a number" : `Must be ${min} or more`
    )
    .transform((v) => (v == null ? undefined : v));
}

/**
 * A date that may be left blank.
 *
 * `z.coerce.date()` on its own is a trap: it coerces `null` to `new Date(null)`, which is
 * 1 January 1970. Clearing a date picker therefore *looked* like it worked and silently
 * stored an epoch date. Matching the empty cases before the coercion is what prevents that.
 */
export function optionalDate() {
  return z
    .union([z.null(), z.undefined(), z.literal(""), z.coerce.date()])
    .transform((v) => (v == null || v === "" ? undefined : v));
}
