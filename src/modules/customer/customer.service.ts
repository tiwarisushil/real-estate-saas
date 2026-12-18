import { Types } from "mongoose";
import { z } from "zod";
import { Customer, KYC_DOCUMENT_TYPES } from "../../models/Customer";
import { Lead } from "../../models/Lead";
import { Property } from "../../models/Property";
import { PropertyActivity } from "../../models/PropertyActivity";
import { ApiError } from "../../utils/ApiError";
import { publicUrl, removeUpload } from "../../middleware/upload";
import { LIVE, unitValueExpr } from "../property/property.service";
import {
  buyerDocumentUploadSchema,
  verifyDocumentSchema,
  createCustomerSchema,
  listCustomersQuerySchema,
  softDeleteSchema,
  updateCustomerSchema,
} from "./customer.validation";

/** Blank strings from the form mean "not set", not an empty value. */
function clean<T extends Record<string, unknown>>(body: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    out[key] = value === "" ? undefined : value;
  }
  return out as T;
}

/** Units this buyer currently holds, newest booking first. */
async function holdingsFor(orgId: string, customerId: Types.ObjectId | string) {
  return Property.find({ organization: orgId, buyer: customerId, ...LIVE })
    .populate("project", "name slug city")
    .populate("tower", "name block")
    .populate("booking.soldBy", "firstName lastName")
    .sort({ "booking.bookedAt": -1, updatedAt: -1 })
    .lean();
}

export async function listCustomers(orgId: string, query: z.infer<typeof listCustomersQuerySchema>) {
  const filter: Record<string, unknown> = { organization: orgId, isActive: !query.deletedOnly };
  if (query.kycStatus) filter.kycStatus = query.kycStatus;
  if (query.search) {
    const rx = { $regex: query.search, $options: "i" };
    filter.$or = [{ firstName: rx }, { lastName: rx }, { phone: rx }, { email: rx }];
  }

  const skip = (query.page - 1) * query.limit;
  const [customers, total] = await Promise.all([
    Customer.find(filter).sort({ createdAt: -1 }).skip(skip).limit(query.limit).lean(),
    Customer.countDocuments(filter),
  ]);

  // One aggregation for the whole page rather than a holdings query per row.
  const rows = await Property.aggregate([
    {
      $match: {
        organization: new Types.ObjectId(orgId),
        buyer: { $in: customers.map((c) => c._id) },
        ...LIVE,
      },
    },
    { $group: { _id: "$buyer", units: { $sum: 1 }, value: { $sum: unitValueExpr } } },
  ]);
  const byBuyer = new Map(rows.map((r) => [String(r._id), r]));

  return {
    customers: customers.map((customer) => ({
      ...customer,
      unitsHeld: byBuyer.get(String(customer._id))?.units ?? 0,
      portfolioValue: byBuyer.get(String(customer._id))?.value ?? 0,
    })),
    meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
  };
}

/**
 * The buyer profile: their details plus everything they hold and every status move on those
 * units — the "what has this person bought from us before" view.
 */
export async function getCustomerById(orgId: string, id: string) {
  const customer = await Customer.findOne({ _id: id, organization: orgId })
    // A buyer keeps naming the lead they were converted from, even once it is removed.
    .populate({
      path: "lead",
      select: "firstName lastName source status createdAt",
      options: { withDeleted: true },
    })
    .populate("createdBy", "firstName lastName")
    .populate("kycDocuments.uploadedBy", "firstName lastName")
    .lean();
  if (!customer) {
    throw new ApiError(404, "Buyer not found");
  }

  const properties = await holdingsFor(orgId, customer._id);
  const timeline = await PropertyActivity.find({
    organization: orgId,
    property: { $in: properties.map((p) => p._id) },
  })
    .populate("performedBy", "firstName lastName")
    .populate("property", "unitNumber")
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  const portfolioValue = properties.reduce(
    (sum, p) => sum + (p.priceRange?.min ?? p.totalPrice ?? 0),
    0
  );
  const paid = properties.reduce((sum, p) => sum + (p.booking?.bookingAmount ?? 0), 0);

  return {
    ...customer,
    properties,
    timeline,
    summary: {
      unitsHeld: properties.length,
      portfolioValue,
      bookingAmountPaid: paid,
      firstBookedAt:
        properties
          .map((p) => p.booking?.bookedAt)
          .filter((d): d is Date => Boolean(d))
          .sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
    },
  };
}

/** Same phone in the same org is almost always the same person — surface it, don't block. */
export async function findDuplicates(orgId: string, phone: string, excludeId?: string) {
  return Customer.find({
    organization: orgId,
    phone,
    ...LIVE,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  })
    .select("firstName lastName phone email")
    .limit(5)
    .lean();
}

export async function createCustomer(orgId: string, userId: string, body: z.infer<typeof createCustomerSchema>) {
  const payload = clean(body);

  if (payload.lead) {
    const lead = await Lead.findOne({ _id: payload.lead, organization: orgId });
    if (!lead) {
      throw new ApiError(400, "That lead does not exist in this organization");
    }
    const alreadyConverted = await Customer.findOne({ lead: payload.lead });
    if (alreadyConverted) {
      throw new ApiError(409, "That lead has already been converted to a buyer");
    }
  }

  const customer = await Customer.create({
    ...payload,
    lead: payload.lead || null,
    organization: orgId,
    createdBy: userId,
  });

  if (payload.lead) {
    await Lead.updateOne({ _id: payload.lead }, { $set: { convertedToCustomer: customer._id } });
  }
  return customer;
}

/**
 * Turns a lead into a buyer, or points it at a buyer who already exists.
 *
 * The buyer's details come from the lead record itself rather than from the request. The
 * caller is saying "this lead bought", not supplying a new person, and reading the fields
 * server-side means the two records cannot disagree the moment they are created.
 *
 * `link` is the repeat-purchaser case: the same phone number coming back for a second unit
 * should join the buyer already on file, not fork into a duplicate that splits their
 * portfolio across two records.
 */
export async function convertLeadToBuyer(
  orgId: string,
  userId: string,
  leadId: string,
  opts: { link?: string | null } = {},
  permissionFilter: Record<string, unknown> = {}
) {
  const lead = await Lead.findOne({ _id: leadId, organization: orgId, ...permissionFilter });
  if (!lead) {
    throw new ApiError(404, "Lead not found");
  }
  if (lead.convertedToCustomer) {
    throw new ApiError(409, "This lead has already been converted to a buyer");
  }

  let customer;
  if (opts.link) {
    customer = await Customer.findOne({ _id: opts.link, organization: orgId, ...LIVE });
    if (!customer) {
      throw new ApiError(400, "That buyer does not exist in this organization");
    }
    // A buyer already carrying a different lead keeps it: the first conversion is the one
    // that says where they came from, and overwriting it would rewrite that history.
    if (!customer.lead) {
      customer.lead = lead._id;
      await customer.save();
    }
  } else {
    customer = await Customer.create({
      organization: orgId,
      firstName: lead.firstName,
      lastName: lead.lastName,
      phone: lead.phone,
      email: lead.email,

      lead: lead._id,
      createdBy: userId,
    });
  }

  lead.convertedToCustomer = customer._id;
  await lead.save();
  return customer;
}

export async function updateCustomer(orgId: string, id: string, body: z.infer<typeof updateCustomerSchema>) {
  const customer = await Customer.findOne({ _id: id, organization: orgId });
  if (!customer) {
    throw new ApiError(404, "Buyer not found");
  }
  // `lead` is set once at conversion; re-pointing it would rewrite history on both records.
  const { lead: _ignored, ...rest } = clean(body);
  Object.assign(customer, rest);
  await customer.save();
  return getCustomerById(orgId, id);
}

/**
 * Soft delete, and only once the buyer holds nothing. A buyer attached to a booked unit is
 * part of that unit's record — removing them would leave the unit pointing at nobody.
 */
export async function softDeleteCustomer(
  orgId: string,
  userId: string,
  id: string,
  body: z.infer<typeof softDeleteSchema>
) {
  const customer = await Customer.findOne({ _id: id, organization: orgId });
  if (!customer) {
    throw new ApiError(404, "Buyer not found");
  }
  if (!customer.isActive) {
    throw new ApiError(409, "This buyer is already in the recycle bin");
  }

  const held = await Property.countDocuments({ organization: orgId, buyer: customer._id, ...LIVE });
  if (held > 0) {
    throw new ApiError(409, `This buyer still holds ${held} unit(s). Release those units first.`);
  }

  customer.isActive = false;
  customer.deletedAt = new Date();
  customer.deletedBy = new Types.ObjectId(userId);
  customer.deleteReason = body.reason;
  await customer.save();
  return customer;
}

export async function restoreCustomer(orgId: string, id: string) {
  const customer = await Customer.findOne({ _id: id, organization: orgId });
  if (!customer) {
    throw new ApiError(404, "Buyer not found");
  }
  if (customer.isActive) {
    throw new ApiError(409, "This buyer is not deleted");
  }
  customer.isActive = true;
  customer.deletedAt = null;
  customer.deletedBy = null;
  customer.deleteReason = undefined;
  await customer.save();
  return customer;
}

/* ------------------------------------------------------------------ documents */

async function findCustomerDoc(orgId: string, id: string) {
  const customer = await Customer.findOne({ _id: id, organization: orgId });
  if (!customer) {
    throw new ApiError(404, "Buyer not found");
  }
  return customer;
}

/**
 * Files against a buyer — identity documents, the agreement, receipts.
 *
 * Kept as one list rather than split into "KYC" and "other": whoever is looking for a
 * payment receipt does not think of it as a different kind of thing from a PAN card, and
 * the split only ever meant guessing which tab a file was filed under.
 */
export async function addDocuments(
  orgId: string,
  id: string,
  userId: string,
  files: Express.Multer.File[],
  meta: z.infer<typeof buyerDocumentUploadSchema>
) {
  if (files.length === 0) {
    throw new ApiError(400, "No files were uploaded");
  }
  const customer = await findCustomerDoc(orgId, id);

  customer.kycDocuments.push(
    ...files.map((file) => ({
      // A chosen name only makes sense for a single file; a batch keeps its own filenames.
      name: files.length === 1 && meta.name ? meta.name : file.originalname,
      documentType: meta.documentType,
      url: publicUrl("documents", file.filename),
      mimeType: file.mimetype,
      size: file.size,
      status: "pending" as const,
      uploadedAt: new Date(),
      uploadedBy: new Types.ObjectId(userId),
    }))
  );

  await customer.save();
  return customer.kycDocuments;
}

export async function removeDocument(orgId: string, id: string, documentId: string) {
  const customer = await findCustomerDoc(orgId, id);
  const document = customer.kycDocuments.find((d) => String(d._id) === documentId);
  if (!document) {
    throw new ApiError(404, "Document not found");
  }

  const url = document.url;
  // `pull` keeps this a mongoose DocumentArray; reassigning a plain array would not.
  customer.kycDocuments.pull({ _id: document._id });
  await customer.save();
  removeUpload(url);

  return customer.kycDocuments;
}

/**
 * Marks one identity document checked. The buyer's overall KYC follows: verified once an
 * identity document passes, back to pending if the last verified one is rejected — so the
 * headline status can never claim more than the file behind it supports.
 */
export async function verifyDocument(
  orgId: string,
  id: string,
  documentId: string,
  body: z.infer<typeof verifyDocumentSchema>
) {
  const customer = await findCustomerDoc(orgId, id);
  const document = customer.kycDocuments.find((d) => String(d._id) === documentId);
  if (!document) {
    throw new ApiError(404, "Document not found");
  }
  if (!KYC_DOCUMENT_TYPES.includes(document.documentType as (typeof KYC_DOCUMENT_TYPES)[number])) {
    throw new ApiError(
      400,
      "Only identity documents are verified — an agreement or a receipt is just a file"
    );
  }

  document.status = body.status;
  document.note = body.note;

  const identity = customer.kycDocuments.filter((d) =>
    KYC_DOCUMENT_TYPES.includes(d.documentType as (typeof KYC_DOCUMENT_TYPES)[number])
  );
  if (identity.some((d) => d.status === "verified")) customer.kycStatus = "verified";
  else if (identity.some((d) => d.status === "rejected")) customer.kycStatus = "rejected";
  else customer.kycStatus = identity.length > 0 ? "submitted" : "pending";

  await customer.save();
  return { documents: customer.kycDocuments, kycStatus: customer.kycStatus };
}
