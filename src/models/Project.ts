import { Schema, model, Types, InferSchemaType } from "mongoose";

/** Document buckets a project collects. Drives the tabs on the project's Files section. */
export const DOCUMENT_CATEGORIES = ["brochure", "floor_plan", "legal", "price_list", "other"] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/**
 * An uploaded file. `url` is the path served by express.static — the bytes live on disk (or
 * later, object storage), never in Mongo.
 */
const projectDocumentSchema = new Schema(
  {
    /** What the file is called in the UI — a given title, or the uploaded filename. */
    name: { type: String, required: true, trim: true },
    /**
     * The filename as uploaded. Kept separately from `name` so renaming a document does not
     * lose what the file actually was, and so the fallback label survives a cleared title.
     */
    fileName: { type: String, trim: true },
    url: { type: String, required: true },
    category: { type: String, enum: DOCUMENT_CATEGORIES, default: "other" },
    mimeType: { type: String },
    size: { type: Number },
    uploadedAt: { type: Date, default: Date.now },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { _id: true }
);

/**
 * A gallery image.
 *
 * Was a bare URL string. Titles turned it into a subdocument, because the stored filename is
 * a UUID — without somewhere to put a human label there is nothing to search a gallery by.
 * `backfillProjectShape` converts the old shape on boot.
 */
const projectImageSchema = new Schema(
  {
    url: { type: String, required: true },
    /** What people call this photo. Falls back to the uploaded filename when unset. */
    title: { type: String, trim: true, maxlength: 120 },
    /** The filename as uploaded — the only readable label when no title has been given. */
    fileName: { type: String, trim: true },
  },
  // Identified by `url`: reordering and removal already key on it, and an _id here would be
  // a second identity for the same thing.
  { _id: false }
);

const projectSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, lowercase: true, trim: true },
    description: { type: String },
    /**
     * `Vocabulary` keys of kind "project_type". Plural because one development is routinely
     * more than one thing — a township with plots and villas, or a tower with shops on the
     * ground floor — and forcing a single choice made those projects unfindable under half
     * of what they actually are.
     */
    projectTypes: {
      type: [String],
      // Mongoose treats an empty array as present, so `required` alone would not catch it.
      validate: {
        validator: (values: string[]) => Array.isArray(values) && values.length > 0,
        message: "Pick at least one project type",
      },
    },
    address: { type: String },
    city: { type: String },
    state: { type: String },
    pincode: { type: String },
    location: {
      type: { type: String, enum: ["Point"], default: "Point" },
      coordinates: { type: [Number], default: [0, 0] }, // [longitude, latitude]
    },
    reraNumber: { type: String },
    totalUnits: { type: Number, default: 0 },
    totalArea: { type: Number },
    priceRange: {
      min: { type: Number },
      max: { type: Number },
    },
    amenities: [{ type: String }],
    /**
     * Named blocks/phases within the project. Towers and units reference these by name, so
     * a township can be laid out as Block → Tower → Unit without forcing that depth on a
     * single-building project, which simply leaves the list empty.
     */
    blocks: [{ type: String, trim: true }],
    /** Gallery images, in display order. Uploaded via /projects/:id/images. */
    images: { type: [projectImageSchema], default: [] },
    /** Brochures, floor plans, legal papers and price lists. */
    documents: { type: [projectDocumentSchema], default: [] },
    /** Legacy single brochure link, superseded by a `brochure` entry in `documents`. */
    brochureUrl: { type: String },
    /** A `Vocabulary` key of kind "project_status". */
    status: { type: String, default: "upcoming" },
    launchDate: { type: Date },
    completionDate: { type: Date },
    manager: { type: Schema.Types.ObjectId, ref: "User" },
    /** Soft delete — historical leads and units must keep resolving their project. */
    isActive: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    deleteReason: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    settings: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

projectSchema.index({ organization: 1, slug: 1 }, { unique: true });
projectSchema.index({ organization: 1, isActive: 1 });
/** Multikey index — the project-type filter matches against an array now. */
projectSchema.index({ organization: 1, projectTypes: 1 });
projectSchema.index({ location: "2dsphere" });

projectSchema.virtual("towers", {
  ref: "Tower",
  localField: "_id",
  foreignField: "project",
});

export type ProjectDocument = InferSchemaType<typeof projectSchema> & { _id: Types.ObjectId };

export const Project = model("Project", projectSchema);
