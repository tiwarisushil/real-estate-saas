import { Types } from "mongoose";
import { z } from "zod";
import { CustomField, type CustomFieldEntity } from "../../models/CustomField";
import { ApiError } from "../../utils/ApiError";
import { slugify } from "../../utils/slugify";
import {
  createCustomFieldSchema,
  reorderCustomFieldsSchema,
  updateCustomFieldSchema,
} from "./customField.validation";

export async function listFields(orgId: string, entity: CustomFieldEntity, opts: { activeOnly?: boolean } = {}) {
  const filter: Record<string, unknown> = { organization: new Types.ObjectId(orgId), entity };
  if (opts.activeOnly) filter.isActive = true;
  return CustomField.find(filter).sort({ order: 1, createdAt: 1 }).lean();
}

async function uniqueKeyFor(orgId: string, entity: CustomFieldEntity, label: string): Promise<string> {
  const base = slugify(label).replace(/-/g, "_") || "field";
  let key = base;
  let suffix = 2;
  while (await CustomField.exists({ organization: orgId, entity, key })) {
    key = `${base}_${suffix}`;
    suffix += 1;
  }
  return key;
}

export async function createField(orgId: string, body: z.infer<typeof createCustomFieldSchema>) {
  const last = await CustomField.findOne({ organization: orgId, entity: body.entity }).sort({ order: -1 }).lean();

  return CustomField.create({
    ...body,
    organization: orgId,
    key: await uniqueKeyFor(orgId, body.entity, body.label),
    order: last ? last.order + 1 : 0,
  });
}

export async function updateField(orgId: string, id: string, body: z.infer<typeof updateCustomFieldSchema>) {
  const field = await CustomField.findOne({ _id: id, organization: orgId });
  if (!field) {
    throw new ApiError(404, "Field not found");
  }

  // Changing type after values exist would leave them uninterpretable, so the type is
  // fixed once created — everything else is editable.
  const { type, ...rest } = body;
  if (type && type !== field.type) {
    throw new ApiError(400, "A field's type can't be changed once it exists. Retire it and add a new one.");
  }

  Object.assign(field, rest);
  await field.save();
  return field;
}

export async function reorderFields(orgId: string, body: z.infer<typeof reorderCustomFieldsSchema>) {
  const owned = await CustomField.countDocuments({
    organization: orgId,
    entity: body.entity,
    _id: { $in: body.ids },
  });
  if (owned !== body.ids.length) {
    throw new ApiError(400, "Reorder list contains a field from another organization");
  }

  await CustomField.bulkWrite(
    body.ids.map((id, index) => ({
      updateOne: { filter: { _id: id, organization: orgId }, update: { $set: { order: index } } },
    }))
  );

  return listFields(orgId, body.entity);
}

/**
 * Deletes a definition. Captured values are left in place on existing records rather than
 * stripped — deleting a field by accident shouldn't destroy the data behind it, and
 * re-adding a field with the same key brings the history back.
 */
export async function deleteField(orgId: string, id: string) {
  const field = await CustomField.findOneAndDelete({ _id: id, organization: orgId });
  if (!field) {
    throw new ApiError(404, "Field not found");
  }
  return { deleted: field.key };
}

/**
 * Checks a submitted `customFields` map against this org's definitions and returns a clean
 * one holding only known, correctly-typed keys — so nothing arbitrary can be written into
 * the Mixed column, and a required field can't be skipped.
 *
 * `partial` is used on edits, where an absent key means "unchanged" rather than "cleared",
 * so required-ness is only enforced on the keys actually supplied.
 */
export async function validateValues(
  orgId: string,
  entity: CustomFieldEntity,
  values: Record<string, unknown> | undefined,
  opts: { partial?: boolean } = {}
): Promise<Record<string, unknown>> {
  const fields = await listFields(orgId, entity, { activeOnly: true });
  if (fields.length === 0) return {};

  const supplied = values ?? {};
  const clean: Record<string, unknown> = {};

  for (const field of fields) {
    const raw = supplied[field.key];
    const missing = raw === undefined || raw === null || raw === "";

    if (missing) {
      // On a partial update an untouched required field is fine; it already has a value.
      if (field.required && !opts.partial) {
        throw new ApiError(400, `"${field.label}" is required`);
      }
      if (raw === null || raw === "") clean[field.key] = null;
      continue;
    }

    switch (field.type) {
      case "number": {
        const num = Number(raw);
        if (Number.isNaN(num)) throw new ApiError(400, `"${field.label}" must be a number`);
        clean[field.key] = num;
        break;
      }
      case "checkbox":
        clean[field.key] = Boolean(raw);
        break;
      case "date": {
        const date = new Date(raw as string);
        if (Number.isNaN(date.getTime())) throw new ApiError(400, `"${field.label}" must be a valid date`);
        clean[field.key] = date;
        break;
      }
      case "select": {
        if (!field.options.includes(String(raw))) {
          throw new ApiError(400, `"${raw}" is not a choice for "${field.label}"`);
        }
        clean[field.key] = String(raw);
        break;
      }
      case "multiselect": {
        const list = Array.isArray(raw) ? raw.map(String) : [String(raw)];
        const unknown = list.find((v) => !field.options.includes(v));
        if (unknown) throw new ApiError(400, `"${unknown}" is not a choice for "${field.label}"`);
        clean[field.key] = list;
        break;
      }
      default:
        clean[field.key] = String(raw).slice(0, 4000);
    }
  }

  return clean;
}
