import { z } from "zod";
import { BUYER_DOCUMENT_TYPES } from "../../models/Customer";
import { optionalId } from "../../utils/validators";

/** Loose on format — Indian numbers arrive with +91, spaces and dashes in every combination. */
const phone = z
  .string()
  .trim()
  .min(6, "Enter a valid phone number")
  .max(20)
  .regex(/^[0-9+\-\s()]+$/, "Phone can only contain digits and + - ( ) characters");

const coApplicant = z.object({
  name: z.string().trim().min(1).max(80),
  relation: z.string().trim().max(40).optional(),
  phone: phone.optional().or(z.literal("")),
  email: z.string().trim().email().optional().or(z.literal("")),
});

export const createCustomerSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().max(60).optional(),
  phone,
  alternatePhone: phone.optional().or(z.literal("")),
  email: z.string().trim().email().optional().or(z.literal("")),
  dateOfBirth: z.coerce.date().optional(),
  address: z.string().trim().max(240).optional(),
  city: z.string().trim().max(60).optional(),
  state: z.string().trim().max(60).optional(),
  pincode: z.string().trim().max(12).optional(),
  panNumber: z.string().trim().max(20).optional(),
  aadhaarNumber: z.string().trim().max(20).optional(),
  occupation: z.string().trim().max(80).optional(),
  companyName: z.string().trim().max(120).optional(),
  coApplicants: z.array(coApplicant).max(5).optional(),
  notes: z.string().trim().max(2000).optional(),
  /** Set when the buyer is created by converting an existing lead. */
  lead: optionalId,
});

export const updateCustomerSchema = createCustomerSchema.partial().extend({
  kycStatus: z.enum(["pending", "submitted", "verified", "rejected"]).optional(),
});

export const listCustomersQuerySchema = z.object({
  search: z.string().optional(),
  kycStatus: z.enum(["pending", "submitted", "verified", "rejected"]).optional(),
  /** Show *only* soft-deleted buyers — the recycle bin view. */
  deletedOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
});

/** Removing a buyer hides a person's whole purchase history, so it has to say why. */
export const softDeleteSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason for removing this buyer").max(500),
});

/** Metadata riding alongside an uploaded buyer document. */
export const buyerDocumentUploadSchema = z.object({
  documentType: z.enum(BUYER_DOCUMENT_TYPES).default("other"),
  /** Friendly name; falls back to the uploaded filename. */
  name: z.string().trim().max(120).optional(),
});

/** Verifying or rejecting an identity document. A rejection has to say what was wrong. */
export const verifyDocumentSchema = z
  .object({
    status: z.enum(["pending", "verified", "rejected"]),
    note: z.string().trim().max(300).optional(),
  })
  .refine((body) => body.status !== "rejected" || Boolean(body.note?.trim()), {
    message: "Say what is wrong with it — the buyer has to know what to send again",
    path: ["note"],
  });
