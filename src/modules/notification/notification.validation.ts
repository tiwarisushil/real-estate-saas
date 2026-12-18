import { z } from "zod";
import { objectId } from "../../utils/validators";

export const listNotificationsQuerySchema = z.object({
  /** The bell's default view is everything; the filter is for "show me what's new". */
  unreadOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** Omitting `ids` marks the whole list read — the "clear the badge" button. */
export const markReadSchema = z.object({
  ids: z.array(objectId).max(100).optional(),
});
