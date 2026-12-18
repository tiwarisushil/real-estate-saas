import { Schema, model, Types, InferSchemaType } from "mongoose";

/**
 * What it costs an organization to sell. Categories are fixed rather than per-tenant: the
 * cost-per-lead and cost-per-booking rollups only mean something if "ad spend" means the
 * same thing across orgs, and a free-text `vendor` plus `notes` covers the local detail.
 */
export const EXPENSE_CATEGORIES = [
  "ad_spend",
  "broker_commission",
  "channel_partner",
  "site_visit_travel",
  "marketing_collateral",
  "events",
  "staff_incentive",
  "software",
  "other",
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/** Categories whose spend is aimed at generating leads — the numerator of cost-per-lead. */
export const ACQUISITION_CATEGORIES: ExpenseCategory[] = [
  "ad_spend",
  "marketing_collateral",
  "events",
  "channel_partner",
];

const expenseSchema = new Schema(
  {
    organization: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    category: { type: String, enum: EXPENSE_CATEGORIES, required: true },
    amount: { type: Number, required: true, min: 0 },
    /** When the money was spent — not when the row was created. Drives every period rollup. */
    spentAt: { type: Date, required: true },
    description: { type: String, trim: true },
    /** Who was paid: an ad platform, a broker, a printer. */
    vendor: { type: String, trim: true },
    /** Attributing spend to a project is what makes per-project cost-per-lead possible. */
    project: { type: Schema.Types.ObjectId, ref: "Project", default: null },
    /**
     * For ad_spend: which lead source this campaign fed. Matching `Lead.source` lets the
     * rollup divide spend by the leads it actually produced.
     */
    leadSource: { type: String, default: null },
    reference: { type: String, trim: true },
    /**
     * The invoice or receipt itself. Optional — plenty of spend is a UPI transfer with
     * nothing to attach — but when an auditor or a partner queries a payment months later,
     * a reference number on its own is not evidence and the paper is long gone.
     *
     * One file per expense deliberately: an expense is one payment, and letting a row
     * accumulate a pile of documents turns "which of these is the invoice?" into a question.
     */
    invoice: {
      name: { type: String, trim: true },
      url: { type: String, trim: true },
      mimeType: { type: String },
      size: { type: Number },
      uploadedAt: { type: Date },
      uploadedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    notes: { type: String, trim: true },
    /** Who recorded this. Never reassigned — it is the audit trail, not an ownership field. */
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

expenseSchema.index({ organization: 1, spentAt: -1 });
expenseSchema.index({ organization: 1, category: 1, spentAt: -1 });
expenseSchema.index({ organization: 1, project: 1 });

export type ExpenseDocument = InferSchemaType<typeof expenseSchema> & { _id: Types.ObjectId };

export const Expense = model("Expense", expenseSchema);
