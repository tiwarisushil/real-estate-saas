import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as customerService from "./customer.service";
import { uploadedFiles } from "../../middleware/upload";
import {
  createCustomerSchema,
  listCustomersQuerySchema,
  softDeleteSchema,
  updateCustomerSchema,
  buyerDocumentUploadSchema,
  verifyDocumentSchema,
} from "./customer.validation";

export const listCustomers = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listCustomersQuerySchema.parse(req.query);
  res.json(await customerService.listCustomers(req.orgId!, query));
});

export const getCustomerById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ customer: await customerService.getCustomerById(req.orgId!, req.params.id) });
});

/** Used by the buyer picker to warn before creating a second record for the same person. */
export const checkDuplicates = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const phone = typeof req.query.phone === "string" ? req.query.phone : "";
  if (!phone) {
    res.json({ duplicates: [] });
    return;
  }
  res.json({ duplicates: await customerService.findDuplicates(req.orgId!, phone) });
});

export const createCustomer = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createCustomerSchema.parse(req.body);
  res.status(201).json({ customer: await customerService.createCustomer(req.orgId!, req.auth!.userId, body) });
});

export const updateCustomer = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateCustomerSchema.parse(req.body);
  res.json({ customer: await customerService.updateCustomer(req.orgId!, req.params.id, body) });
});

export const deleteCustomer = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = softDeleteSchema.parse(req.body);
  await customerService.softDeleteCustomer(req.orgId!, req.auth!.userId, req.params.id, body);
  res.json({ message: "Buyer moved to the recycle bin" });
});

export const restoreCustomer = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ customer: await customerService.restoreCustomer(req.orgId!, req.params.id) });
});

export const addDocuments = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const meta = buyerDocumentUploadSchema.parse(req.body ?? {});
  const documents = await customerService.addDocuments(
    req.orgId!,
    req.params.id,
    req.auth!.userId,
    uploadedFiles(req),
    meta
  );
  res.status(201).json({ documents });
});

export const removeDocument = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const documents = await customerService.removeDocument(req.orgId!, req.params.id, req.params.documentId);
  res.json({ documents });
});

export const verifyDocument = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = verifyDocumentSchema.parse(req.body);
  res.json(
    await customerService.verifyDocument(req.orgId!, req.params.id, req.params.documentId, body)
  );
});
