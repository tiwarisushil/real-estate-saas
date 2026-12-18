import { Types } from "mongoose";
import { z } from "zod";
import { Expense, ACQUISITION_CATEGORIES } from "../../models/Expense";
import { Lead } from "../../models/Lead";
import { Project } from "../../models/Project";
import { ApiError } from "../../utils/ApiError";
import { publicUrl, removeUpload } from "../../middleware/upload";
import { stageKeys } from "../leadStatus/leadStatus.service";
import {
  createExpenseSchema,
  listExpensesQuerySchema,
  summaryQuerySchema,
  updateExpenseSchema,
} from "./expense.validation";

function scoped(orgId: string, extra: Record<string, unknown> = {}) {
  return { organization: new Types.ObjectId(orgId), ...extra };
}

/** Shared date/project narrowing so the list and the summary always agree on the window. */
function windowFilter(orgId: string, query: { project?: string; startDate?: Date; endDate?: Date }) {
  const filter: Record<string, unknown> = scoped(orgId);
  if (query.project) filter.project = new Types.ObjectId(query.project);
  if (query.startDate || query.endDate) {
    filter.spentAt = {
      ...(query.startDate ? { $gte: query.startDate } : {}),
      ...(query.endDate ? { $lte: query.endDate } : {}),
    };
  }
  return filter;
}

async function assertProjectInOrg(orgId: string, projectId?: string | null) {
  if (!projectId) return;
  const ok = await Project.exists({ _id: projectId, organization: orgId });
  if (!ok) throw new ApiError(400, "Project does not exist in this organization");
}

export async function listExpenses(orgId: string, query: z.infer<typeof listExpensesQuerySchema>) {
  const filter = windowFilter(orgId, query);
  if (query.category) filter.category = query.category;
  if (query.search) {
    filter.$or = [
      { description: { $regex: query.search, $options: "i" } },
      { vendor: { $regex: query.search, $options: "i" } },
      { reference: { $regex: query.search, $options: "i" } },
    ];
  }

  const skip = (query.page - 1) * query.limit;

  const [expenses, total, totalAmount] = await Promise.all([
    Expense.find(filter)
      .populate("project", "name")
      .populate("createdBy", "firstName lastName")
      .populate("invoice.uploadedBy", "firstName lastName")
      .sort(query.sort || "-spentAt")
      .skip(skip)
      .limit(query.limit)
      .lean(),
    Expense.countDocuments(filter),
    Expense.aggregate<{ total: number }>([
      { $match: filter },
      { $group: { _id: null, total: { $sum: "$amount" } } },
    ]),
  ]);

  return {
    expenses,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
      // Total across the whole filtered set, not just this page.
      totalAmount: totalAmount[0]?.total ?? 0,
    },
  };
}

export async function createExpense(orgId: string, createdBy: string, body: z.infer<typeof createExpenseSchema>) {
  await assertProjectInOrg(orgId, body.project);

  return Expense.create({
    ...body,
    organization: orgId,
    project: body.project || null,
    leadSource: body.leadSource || null,
    createdBy,
  });
}

export async function updateExpense(orgId: string, id: string, body: z.infer<typeof updateExpenseSchema>) {
  await assertProjectInOrg(orgId, body.project);

  const expense = await Expense.findOne({ _id: id, ...scoped(orgId) });
  if (!expense) {
    throw new ApiError(404, "Expense not found");
  }

  const { project, ...rest } = body;
  if (project !== undefined) expense.project = project ? new Types.ObjectId(project) : null;
  Object.assign(expense, rest);
  await expense.save();
  return expense;
}

export async function deleteExpense(orgId: string, id: string) {
  const expense = await Expense.findOneAndDelete({ _id: id, ...scoped(orgId) });
  if (!expense) {
    throw new ApiError(404, "Expense not found");
  }
  // Otherwise the invoice file outlives the row that pointed at it, and nothing will ever
  // reference it again.
  removeUpload(expense.invoice?.url);
}

/**
 * Attaches the invoice or receipt. Replacing one deletes the file it replaces rather than
 * orphaning it on disk.
 */
export async function attachInvoice(
  orgId: string,
  id: string,
  userId: string,
  file: Express.Multer.File | undefined,
  name?: string
) {
  if (!file) {
    throw new ApiError(400, "No file was uploaded");
  }

  const expense = await Expense.findOne({ _id: id, ...scoped(orgId) });
  if (!expense) {
    removeUpload(publicUrl("documents", file.filename));
    throw new ApiError(404, "Expense not found");
  }

  const previous = expense.invoice?.url;
  expense.invoice = {
    name: name?.trim() || file.originalname,
    url: publicUrl("documents", file.filename),
    mimeType: file.mimetype,
    size: file.size,
    uploadedAt: new Date(),
    uploadedBy: new Types.ObjectId(userId),
  };
  await expense.save();
  removeUpload(previous);

  return expense.invoice;
}

export async function removeInvoice(orgId: string, id: string) {
  const expense = await Expense.findOne({ _id: id, ...scoped(orgId) });
  if (!expense) {
    throw new ApiError(404, "Expense not found");
  }
  if (!expense.invoice?.url) {
    throw new ApiError(404, "This expense has no invoice attached");
  }

  const previous = expense.invoice.url;
  expense.set("invoice", undefined);
  await expense.save();
  removeUpload(previous);
}

/**
 * What the org spent over the window, and what it got for it.
 *
 * Cost-per-lead divides *acquisition* spend only — commission and incentives are paid on a
 * sale that already happened, so folding them in would overstate what it costs to source a
 * lead. Cost-per-booking divides total spend, because closing a deal genuinely incurs all
 * of it.
 */
export async function getSummary(orgId: string, query: z.infer<typeof summaryQuerySchema>) {
  const filter = windowFilter(orgId, query);

  // Leads are counted over the same window so the ratios compare like with like.
  const leadFilter: Record<string, unknown> = scoped(orgId);
  if (query.project) leadFilter.project = new Types.ObjectId(query.project);
  if (query.startDate || query.endDate) {
    leadFilter.createdAt = {
      ...(query.startDate ? { $gte: query.startDate } : {}),
      ...(query.endDate ? { $lte: query.endDate } : {}),
    };
  }

  const stages = await stageKeys(orgId);

  const [byCategory, byMonth, bySource, leadCount, wonCount] = await Promise.all([
    Expense.aggregate<{ _id: string; total: number; count: number }>([
      { $match: filter },
      { $group: { _id: "$category", total: { $sum: "$amount" }, count: { $sum: 1 } } },
      { $sort: { total: -1 } },
    ]),
    Expense.aggregate<{ _id: string; total: number }>([
      { $match: filter },
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$spentAt" } }, total: { $sum: "$amount" } } },
      { $sort: { _id: 1 } },
      { $limit: 24 },
    ]),
    Expense.aggregate<{ _id: string | null; total: number }>([
      { $match: { ...filter, leadSource: { $ne: null } } },
      { $group: { _id: "$leadSource", total: { $sum: "$amount" } } },
      { $sort: { total: -1 } },
    ]),
    Lead.countDocuments(leadFilter),
    Lead.countDocuments({ ...leadFilter, status: { $in: stages.won } }),
  ]);

  const totalSpend = byCategory.reduce((sum, row) => sum + row.total, 0);
  const acquisitionSpend = byCategory
    .filter((row) => ACQUISITION_CATEGORIES.includes(row._id as (typeof ACQUISITION_CATEGORIES)[number]))
    .reduce((sum, row) => sum + row.total, 0);

  // Leads sourced per channel, so spend per source can be turned into cost per lead.
  const leadsBySource = await Lead.aggregate<{ _id: string; count: number }>([
    { $match: leadFilter },
    { $group: { _id: "$source", count: { $sum: 1 } } },
  ]);
  const leadsPerSource = new Map(leadsBySource.map((row) => [row._id, row.count]));

  return {
    totalSpend,
    acquisitionSpend,
    leadCount,
    wonCount,
    costPerLead: leadCount > 0 ? Math.round(acquisitionSpend / leadCount) : 0,
    costPerBooking: wonCount > 0 ? Math.round(totalSpend / wonCount) : 0,
    byCategory: byCategory.map((row) => ({ category: row._id, total: row.total, count: row.count })),
    byMonth: byMonth.map((row) => ({ month: row._id, total: row.total })),
    bySource: bySource.map((row) => {
      const leads = leadsPerSource.get(row._id ?? "") ?? 0;
      return {
        source: row._id ?? "unattributed",
        total: row.total,
        leads,
        costPerLead: leads > 0 ? Math.round(row.total / leads) : 0,
      };
    }),
  };
}
