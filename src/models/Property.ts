import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * Which way a unit faces, and which way a buyer wants one to.
 *
 * Exported because a lead's stated preference has to be drawn from the very same list —
 * matching "wants east-facing" against the stock is only possible while both spell it the
 * same way, and vastu makes this one of the first questions asked on a call.
 */
export const FACINGS = ["north", "south", "east", "west", "north_east", "north_west", "south_east", "south_west"] as const;
export type Facing = (typeof FACINGS)[number];

const propertySchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    project: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    tower: { type: Schema.Types.ObjectId, ref: "Tower", default: null }, // null for plots/villas
    /**
     * Optional phase/block label. Large layouts are sold as "Block C, Tower 2" — and plots
     * and villas have a block but no tower at all, so this can't hang off Tower alone.
     */
    block: { type: String, trim: true, default: null },
    unitNumber: { type: String, required: true, trim: true },
    floor: { type: Number, default: null },
    propertyType: {
      type: String,
      enum: ["flat", "shop", "office", "plot", "villa", "penthouse", "studio"],
      required: true,
    },
    category: { type: String, enum: ["residential", "commercial"], default: "residential" },
    bedrooms: { type: Number },
    bathrooms: { type: Number },
    balconies: { type: Number },
    carpetArea: { type: Number },
    builtUpArea: { type: Number },
    /** "Super area" in the sales sheet — the saleable area a buyer is quoted on. */
    superBuiltUpArea: { type: Number },
    plotArea: { type: Number },
    facing: { type: String, enum: FACINGS },
    basePrice: { type: Number },
    /**
     * Asking band for the unit. Units are quoted as a range because the final number moves
     * with floor rise, PLC and negotiation, so a single figure was never the truth.
     */
    priceRange: {
      min: { type: Number },
      max: { type: Number },
    },
    /** Legacy single figure, kept so records created before price ranges still report a value. */
    totalPrice: { type: Number },
    priceBreakup: {
      basePrice: { type: Number },
      gst: { type: Number },
      stampDuty: { type: Number },
      registration: { type: Number },
      maintenance: { type: Number },
      otherCharges: { type: Number },
    },
    floorPlan: { type: String },
    images: [{ type: String }],
    amenities: [{ type: String }],
    /**
     * Everything the unit has that its bedroom count does not say: a servant room, a puja
     * room, a study. Each entry is a `Vocabulary` key of kind "unit_feature", so the list is
     * the organization's own — regional and segment-specific, and free text here would make
     * "Pooja room" and "Puja Room" two different things nobody could count.
     *
     * Distinct from `amenities` above, which describes the building (gym, clubhouse) rather
     * than the layout of this unit. Note that `amenities` is currently written by nothing.
     */
    features: [{ type: String }],
    /** A `Vocabulary` key of kind "property_status" — orgs add "on hold", "token received". */
    status: { type: String, default: "available" },
    /** The note recorded on the most recent status change. Full history lives in PropertyActivity. */
    statusNote: { type: String },
    statusChangedAt: { type: Date },
    /**
     * Who this unit is reserved/booked/sold to. Set when the status moves into a holding
     * stage; the buyer's profile reads back off this to list everything they hold.
     */
    buyer: { type: Schema.Types.ObjectId, ref: "Customer", default: null },
    booking: {
      bookedAt: { type: Date },
      /** Token/booking amount received, not the full consideration. */
      bookingAmount: { type: Number },
      agreementValue: { type: Number },
      /** Sales person credited with the deal. */
      soldBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    },
    /** Soft delete. `isActive: false` hides the unit everywhere but keeps history intact. */
    isActive: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    deleteReason: { type: String },
  },
  { timestamps: true }
);

propertySchema.index({ organization: 1 });
/**
 * Unit numbers are unique per project only among live units — a soft-deleted A-501 must not
 * block re-creating A-501, so the index is partial on isActive rather than plain unique.
 */
propertySchema.index({ project: 1, unitNumber: 1 }, { unique: true, partialFilterExpression: { isActive: true } });
propertySchema.index({ organization: 1, status: 1, propertyType: 1 });
propertySchema.index({ organization: 1, buyer: 1 });
/** "What did we book in September" — an indexed range rather than a collection scan. */
propertySchema.index({ organization: 1, "booking.bookedAt": -1 });

export type PropertyDocument = InferSchemaType<typeof propertySchema> & { _id: Types.ObjectId };

export const Property = model("Property", propertySchema);
