import { z } from "zod";
import { CUSTOM_FIELD_ENTITIES, CUSTOM_FIELD_TYPES } from "../../models/CustomField";

export const entityQuerySchema = z.object({
  entity: z.enum(CUSTOM_FIELD_ENTITIES).default("lead"),
});

const base = {
  label: z.string().trim().min(1).max(60),
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  required: z.boolean().optional(),
  helpText: z.string().trim().max(200).optional(),
  placeholder: z.string().trim().max(80).optional(),
  showInList: z.boolean().optional(),
};

/** A select with no choices would render an empty, unusable dropdown. */
const needsOptions = (data: { type: string; options?: string[] }) =>
  !["select", "multiselect"].includes(data.type) || (data.options?.length ?? 0) > 0;

export const createCustomFieldSchema = z
  .object({ entity: z.enum(CUSTOM_FIELD_ENTITIES).default("lead"), ...base })
  .refine(needsOptions, { message: "Add at least one choice for a select field", path: ["options"] });

export const updateCustomFieldSchema = z
  .object({
    label: base.label.optional(),
    type: base.type.optional(),
    options: base.options,
    required: base.required,
    helpText: base.helpText,
    placeholder: base.placeholder,
    showInList: base.showInList,
    isActive: z.boolean().optional(),
  })
  .refine((data) => !data.type || needsOptions({ type: data.type, options: data.options }), {
    message: "Add at least one choice for a select field",
    path: ["options"],
  });

export const reorderCustomFieldsSchema = z.object({
  entity: z.enum(CUSTOM_FIELD_ENTITIES).default("lead"),
  ids: z.array(z.string()).min(1),
});
