import { z } from "zod";
import { STATUS_STAGES } from "../../models/LeadStatus";

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Colour must be a 6-digit hex value like #2563eb");

export const createLeadStatusSchema = z.object({
  label: z.string().trim().min(1).max(40),
  color: hexColor.optional(),
  stage: z.enum(STATUS_STAGES).optional(),
  requiresRemark: z.boolean().optional(),
  schedulesVisit: z.boolean().optional(),
  completesVisit: z.boolean().optional(),
  convertsToBuyer: z.boolean().optional(),
  /** Where to slot it in; appended to the end when omitted. */
  order: z.number().int().min(0).optional(),
});

export const updateLeadStatusSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  color: hexColor.optional(),
  stage: z.enum(STATUS_STAGES).optional(),
  requiresRemark: z.boolean().optional(),
  schedulesVisit: z.boolean().optional(),
  completesVisit: z.boolean().optional(),
  convertsToBuyer: z.boolean().optional(),
  isActive: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export const reorderLeadStatusesSchema = z.object({
  /** Status ids in their new top-to-bottom order. */
  ids: z.array(z.string()).min(1),
});

/** Leads on a deleted status have to land somewhere; the caller picks where. */
export const deleteLeadStatusSchema = z.object({
  reassignTo: z.string().min(1),
});
