import { Schema, model, Types, InferSchemaType } from "mongoose";

export const CUSTOM_FIELD_TYPES = ["text", "textarea", "number", "date", "select", "multiselect", "checkbox"] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

/** Records that can carry organization-defined fields. Leads first; the rest can follow. */
export const CUSTOM_FIELD_ENTITIES = ["lead"] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

/**
 * An extra field an organization wants to capture that the schema doesn't have — "loan
 * required", "possession timeline", "who referred them", "car parking needed".
 *
 * Values live in the record's own `customFields` map, keyed by `key`. That map was already
 * on `Lead` and unused; these definitions are what give it meaning and make it validatable,
 * filterable and displayable instead of a free-for-all.
 */
const customFieldSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    entity: { type: String, enum: CUSTOM_FIELD_ENTITIES, required: true, default: "lead" },
    /** Stable identifier used as the key inside `customFields`. Never reassigned on rename. */
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    type: { type: String, enum: CUSTOM_FIELD_TYPES, required: true, default: "text" },
    /** Choices for select/multiselect, ignored for every other type. */
    options: [{ type: String, trim: true }],
    required: { type: Boolean, default: false },
    helpText: { type: String, trim: true },
    placeholder: { type: String, trim: true },
    /** Adds a column to the list view. Off by default — tables get crowded fast. */
    showInList: { type: Boolean, default: false },
    order: { type: Number, default: 0 },
    /** Retired fields keep their captured values but leave the form. */
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);

customFieldSchema.index({ organization: 1, entity: 1, key: 1 }, { unique: true });
customFieldSchema.index({ organization: 1, entity: 1, order: 1 });

export type CustomFieldDocument = InferSchemaType<typeof customFieldSchema> & { _id: Types.ObjectId };

export const CustomField = model("CustomField", customFieldSchema);
