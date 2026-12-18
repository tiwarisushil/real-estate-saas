import { z } from "zod";
import { objectId } from "../../utils/validators";

/**
 * How many months the comparison strip covers. Independent of the report window on purpose
 * — see `monthly.ts`. Capped at two years: past that the columns are too thin to read and
 * the aggregation stops being cheap.
 */
const months = z.coerce.number().int().min(1).max(24).default(6);

/**
 * The window filters on when leads were *created*, so a source's conversion is measured
 * against the leads it actually produced in that period.
 */
export const leadReportQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  project: objectId.optional(),
  source: z.string().trim().max(60).optional(),
  assignedTo: objectId.optional(),
  months,
});

/**
 * The team window covers *closing activity* — visits held, calls made, deals decided — so
 * a month's performance is what happened that month, not what happened to leads that
 * arrived in it. Current workload ignores the window entirely; it is always "right now".
 */
export const teamReportQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  months,
});

/**
 * Project performance. The window filters on when a unit was *held* — reserved, booked or
 * sold — because that is when the sale happened; filtering on when the unit was created
 * would report a tower's launch date instead of its sales.
 */
export const projectReportQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  project: objectId.optional(),
  months,
});
