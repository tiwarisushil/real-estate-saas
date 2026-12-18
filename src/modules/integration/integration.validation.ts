import { Types } from "mongoose";
import { z } from "zod";
import { INTEGRATION_PROVIDERS } from "../../models/Integration";

const objectId = z.string().refine((v) => Types.ObjectId.isValid(v), "Invalid id");

export const providerParamSchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS),
});

export const upsertIntegrationSchema = z.object({
  credentials: z.record(z.string()).optional(),
  config: z.record(z.unknown()).optional(),
  fieldMapping: z.record(z.string()).optional(),
  defaults: z
    .object({
      project: objectId.nullable().optional().or(z.literal("")),
      assignedTo: objectId.nullable().optional().or(z.literal("")),
      priority: z.enum(["hot", "warm", "cold", "medium"]).optional(),
    })
    .optional(),
  isActive: z.boolean().optional(),
  /** null restores the platform default; 0 switches polling off for this organization. */
  syncMinutes: z
    .union([z.literal(0), z.number().int().min(5).max(1440)])
    .nullable()
    .optional(),
});

export const listEventsQuerySchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const metaAppSchema = z.object({
  // Meta app ids are numeric strings; catching a pasted URL or a name here saves a confusing
  // round trip to Facebook that comes back as a generic OAuth error.
  appId: z
    .string()
    .trim()
    .regex(/^\d{8,25}$/, "An App ID is the long number from Settings → Basic, digits only"),
  /** Blank means "keep the stored secret" — it is never sent back to the browser to re-submit. */
  appSecret: z.string().trim().min(10, "That doesn't look like an app secret").optional().or(z.literal("")),
});

export const metaPageSchema = z.object({
  pageId: z.string().trim().min(1, "Pick a page"),
});

export const metaImportSchema = z.object({
  formIds: z.array(z.string()).optional(),
  /**
   * How far back to look. Capped at 90 because that is Meta's own retention limit — they delete
   * lead data after 90 days and it cannot be recovered, by API or by support. Offering "180 days"
   * would be offering something that silently returns nothing.
   */
  days: z.coerce.number().int().min(1).max(90).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
});
