import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import * as expenseService from "./expense.service";
import { uploadedFile } from "../../middleware/upload";
import {
  createExpenseSchema,
  listExpensesQuerySchema,
  summaryQuerySchema,
  updateExpenseSchema,
} from "./expense.validation";

export const listExpenses = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listExpensesQuerySchema.parse(req.query);
  res.json(await expenseService.listExpenses(req.orgId!, query));
});

export const getSummary = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = summaryQuerySchema.parse(req.query);
  res.json({ summary: await expenseService.getSummary(req.orgId!, query) });
});

export const createExpense = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createExpenseSchema.parse(req.body);
  const expense = await expenseService.createExpense(req.orgId!, req.auth!.userId, body);
  res.status(201).json({ expense });
});

export const updateExpense = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateExpenseSchema.parse(req.body);
  const expense = await expenseService.updateExpense(req.orgId!, req.params.id, body);
  res.json({ expense });
});

export const deleteExpense = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await expenseService.deleteExpense(req.orgId!, req.params.id);
  res.json({ message: "Expense deleted" });
});

export const attachInvoice = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const name = typeof req.body?.name === "string" ? req.body.name : undefined;
  const invoice = await expenseService.attachInvoice(
    req.orgId!,
    req.params.id,
    req.auth!.userId,
    uploadedFile(req),
    name
  );
  res.status(201).json({ invoice });
});

export const removeInvoice = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await expenseService.removeInvoice(req.orgId!, req.params.id);
  res.json({ message: "Invoice removed" });
});
