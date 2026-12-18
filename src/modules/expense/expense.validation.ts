import { z } from "zod";
import { EXPENSE_CATEGORIES } from "../../models/Expense";
import { objectId, optionalId } from "../../utils/validators";
// optionalId now comes from the shared validators, so every module agrees on what
// "nothing selected" looks like.

export const createExpenseSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES),
  amount: z.number().positive("Amount must be greater than zero").max(1_000_000_000),
  spentAt: z.coerce.date(),
  description: z.string().trim().max(300).optional(),
  vendor: z.string().trim().max(120).optional(),
  project: optionalId,
  leadSource: z.string().trim().max(40).optional().nullable(),
  reference: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const updateExpenseSchema = createExpenseSchema.partial();

export const listExpensesQuerySchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES).optional(),
  project: objectId.optional(),
  search: z.string().optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  sort: z.string().optional(),
});

/** The summary endpoint takes the same window as the list, minus pagination. */
export const summaryQuerySchema = z.object({
  project: objectId.optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
});
