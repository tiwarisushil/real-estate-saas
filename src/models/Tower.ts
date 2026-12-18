import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * One line of a tower's typical floor: "five 1BHK of 650 sqft". Stored so more floors can be
 * added later, or the layout copied to the next tower, without re-entering the mix.
 *
 * A stencil, never a source of truth. The units themselves are the inventory; this only
 * describes how they were stamped out, and anyone editing a unit afterwards is right and
 * this is simply out of date.
 */
const floorMixSchema = new Schema(
  {
    count: { type: Number, required: true, min: 1 },
    label: { type: String, trim: true },
    propertyType: { type: String, required: true },
    category: { type: String },
    bedrooms: { type: Number },
    bathrooms: { type: Number },
    balconies: { type: Number },
    carpetArea: { type: Number },
    builtUpArea: { type: Number },
    superBuiltUpArea: { type: Number },
    facing: { type: String },
    basePrice: { type: Number },
    priceRange: { min: { type: Number }, max: { type: Number } },
    /** `unit_feature` vocabulary keys — see `Property.features`. */
    features: { type: [String], default: undefined },
  },
  { _id: false }
);

const towerSchema = new Schema(
  {
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    name: { type: String, required: true, trim: true },
    /**
     * Optional block/phase this tower sits in. Township-scale projects group towers under
     * blocks ("Block C — Towers 5 & 6"); a single-tower project simply leaves it empty.
     */
    block: { type: String, trim: true, default: null },
    totalFloors: { type: Number, required: true },
    unitsPerFloor: { type: Number },
    totalUnits: { type: Number, default: 0 },
    /** The typical floor, as last stamped. See `floorMixSchema` — a stencil, not state. */
    floorMix: { type: [floorMixSchema], default: [] },
    /** Numbering the mix was last stamped with, so extending a tower matches what is there. */
    numbering: {
      prefix: { type: String, trim: true },
      suffix: { type: String, trim: true },
      unitDigits: { type: Number },
      startAt: { type: Number },
      skipPositions: { type: [Number], default: undefined },
      floorLabels: { type: Schema.Types.Mixed },
    },
    status: {
      type: String,
      enum: ["upcoming", "under_construction", "completed"],
      default: "under_construction",
    },
  },
  { timestamps: true }
);

towerSchema.index({ project: 1 });

export type TowerDocument = InferSchemaType<typeof towerSchema> & { _id: Types.ObjectId };

export const Tower = model("Tower", towerSchema);
