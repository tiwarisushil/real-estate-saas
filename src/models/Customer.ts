import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * What a buyer's file actually contains in an Indian sale. Fixed rather than per-org: KYC
 * verification keys off identity documents, and the categories map to what a bank or a
 * registrar asks for, not to how one builder words things.
 */
export const BUYER_DOCUMENT_TYPES = [
  "pan",
  "aadhaar",
  "passport",
  "address_proof",
  "income_proof",
  "bank_statement",
  "photo",
  "agreement",
  "allotment_letter",
  "payment_receipt",
  "loan_sanction",
  "other",
] as const;
export type BuyerDocumentType = (typeof BUYER_DOCUMENT_TYPES)[number];

/** Identity documents. KYC cannot be verified until at least one of these is on file. */
export const KYC_DOCUMENT_TYPES: BuyerDocumentType[] = ["pan", "aadhaar", "passport"];

/**
 * A buyer. Most arrive by converting a lead, but a walk-in who books on the spot never was
 * one — so `lead` is optional and the uniqueness constraint only applies when it is set.
 */
const customerSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    lead: { type: Schema.Types.ObjectId, ref: "Lead", default: null },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, trim: true },
    email: { type: String, lowercase: true, trim: true },
    phone: { type: String, required: true },
    alternatePhone: { type: String },
    dateOfBirth: { type: Date },
    address: { type: String },
    city: { type: String },
    state: { type: String },
    pincode: { type: String },
    panNumber: { type: String },
    aadhaarNumber: { type: String },
    occupation: { type: String },
    companyName: { type: String },
    /** Co-applicants on the booking — spouse, parent, or a second investor. */
    coApplicants: [
      {
        name: { type: String, trim: true },
        relation: { type: String, trim: true },
        phone: { type: String, trim: true },
        email: { type: String, lowercase: true, trim: true },
      },
    ],
    kycStatus: { type: String, enum: ["pending", "submitted", "verified", "rejected"], default: "pending" },
    /**
     * Everything on file for this buyer — identity documents, the agreement, receipts.
     *
     * One list rather than "KYC documents" and "other documents" separately: a payment
     * receipt and a PAN card are the same thing to whoever is looking for them, and the
     * split only ever meant somebody had to guess which tab a file was under. `documentType`
     * says what each one is, and `KYC_DOCUMENT_TYPES` picks out the identity ones.
     */
    kycDocuments: [
      {
        /** What the file is called on screen; defaults to the uploaded filename. */
        name: { type: String, trim: true },
        documentType: { type: String, enum: BUYER_DOCUMENT_TYPES, default: "other" },
        url: { type: String, required: true },
        mimeType: { type: String },
        size: { type: Number },
        /** Only meaningful on identity documents — the rest are just files. */
        status: { type: String, enum: ["pending", "verified", "rejected"], default: "pending" },
        note: { type: String, trim: true },
        uploadedAt: { type: Date, default: Date.now },
        uploadedBy: { type: Schema.Types.ObjectId, ref: "User" },
      },
    ],
    notes: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    /** Soft delete — a buyer attached to a booked unit is never really removable. */
    isActive: { type: Boolean, default: true },
    deletedAt: { type: Date, default: null },
    deletedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    deleteReason: { type: String },
  },
  { timestamps: true }
);

customerSchema.index({ organization: 1 });
customerSchema.index({ organization: 1, phone: 1 });
customerSchema.index({ organization: 1, isActive: 1 });
/** One customer per lead, but only among records that actually came from a lead. */
customerSchema.index(
  { lead: 1 },
  { unique: true, partialFilterExpression: { lead: { $type: "objectId" } } }
);

export type CustomerDocument = InferSchemaType<typeof customerSchema> & { _id: Types.ObjectId };

export const Customer = model("Customer", customerSchema);
