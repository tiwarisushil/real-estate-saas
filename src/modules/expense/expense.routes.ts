import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { runUpload, uploadInvoice } from "../../middleware/upload";
import {
  attachInvoice,
  createExpense,
  deleteExpense,
  getSummary,
  listExpenses,
  removeInvoice,
  updateExpense,
} from "./expense.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("expenses", "read"), listExpenses);
router.get("/summary", requirePermission("expenses", "read"), getSummary);
router.post("/", requirePermission("expenses", "create"), createExpense);
router.put("/:id", requirePermission("expenses", "update"), updateExpense);

/** The invoice or receipt backing the payment. Optional, and one per expense. */
router.post(
  "/:id/invoice",
  requirePermission("expenses", "update"),
  runUpload(uploadInvoice),
  attachInvoice
);
router.delete("/:id/invoice", requirePermission("expenses", "update"), removeInvoice);
router.delete("/:id", requirePermission("expenses", "delete"), deleteExpense);

export default router;
