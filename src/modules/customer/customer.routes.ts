import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { runUpload, uploadDocuments } from "../../middleware/upload";
import {
  addDocuments,
  removeDocument,
  verifyDocument,
  checkDuplicates,
  createCustomer,
  deleteCustomer,
  getCustomerById,
  listCustomers,
  restoreCustomer,
  updateCustomer,
} from "./customer.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("customers", "read"), listCustomers);
router.get("/duplicates", requirePermission("customers", "read"), checkDuplicates);
router.post("/", requirePermission("customers", "create"), createCustomer);
router.get("/:id", requirePermission("customers", "read"), getCustomerById);
router.put("/:id", requirePermission("customers", "update"), updateCustomer);
// Soft delete, and only when the buyer holds no units.
router.delete("/:id", requirePermission("customers", "delete"), deleteCustomer);
router.post("/:id/restore", requirePermission("customers", "delete"), restoreCustomer);

/** The buyer's file — identity documents, agreements, receipts. */
router.post(
  "/:id/documents",
  requirePermission("customers", "update"),
  runUpload(uploadDocuments),
  addDocuments
);
router.delete("/:id/documents/:documentId", requirePermission("customers", "update"), removeDocument);
/** Checking an identity document is its own permission — it is a compliance decision. */
router.patch(
  "/:id/documents/:documentId/verify",
  requirePermission("customers", "verify_kyc"),
  verifyDocument
);

export default router;
