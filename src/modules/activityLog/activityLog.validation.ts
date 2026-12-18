import { z } from "zod";
import { ACTIVITY_MODULES } from "../../utils/activityLog";
import { objectId } from "../../utils/validators";

export const listActivityQuerySchema = z.object({
  module: z.enum(ACTIVITY_MODULES).optional(),
  action: z.string().trim().max(60).optional(),
  performedBy: objectId.optional(),
  /** Text search against the human summary — "who did what" in plain words. */
  search: z.string().trim().max(120).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
