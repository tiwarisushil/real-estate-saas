import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import { holdsPermission, resolveLeadScope, resolveLeadWriteScope } from "../../middleware/permission";
import * as leadService from "./lead.service";
import * as assignmentService from "./assignment.service";
import * as importService from "./import.service";
import * as customerService from "../customer/customer.service";
import { ApiError } from "../../utils/ApiError";
import { parseCsv } from "../../utils/csv";
import { csvFilename } from "../../utils/csv";
import {
  assignLeadSchema,
  bulkActionSchema,
  changeStatusSchema,
  convertLeadSchema,
  createActivitySchema,
  createLeadSchema,
  exportLeadsQuerySchema,
  listLeadsQuerySchema,
  importOptionsSchema,
  softDeleteSchema,
  updateLeadSchema,
} from "./lead.validation";

export const listLeads = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listLeadsQuerySchema.parse(req.query);
  const scope = await resolveLeadScope(req);
  const { leads, meta } = await leadService.listLeads(req.orgId!, query, scope);
  res.json({ leads, meta });
});

export const getPipeline = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveLeadScope(req);
  res.json({ pipeline: await leadService.getPipeline(req.orgId!, scope) });
});

export const findDuplicates = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const phone = typeof req.query.phone === "string" ? req.query.phone : undefined;
  const email = typeof req.query.email === "string" ? req.query.email : undefined;
  res.json({ duplicates: await leadService.findDuplicates(req.orgId!, phone, email) });
});

export const getLeadById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveLeadScope(req);
  res.json({ lead: await leadService.getLeadById(req.orgId!, req.params.id, scope) });
});

export const createLead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createLeadSchema.parse(req.body);
  res.status(201).json({ lead: await leadService.createLead(req.orgId!, req.auth!.userId, body) });
});

export const updateLead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateLeadSchema.parse(req.body);
  const scope = await resolveLeadWriteScope(req);
  res.json({ lead: await leadService.updateLead(req.orgId!, req.auth!.userId, req.params.id, body, scope) });
});

export const changeStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = changeStatusSchema.parse(req.body);
  const scope = await resolveLeadWriteScope(req);
  // Creating a buyer is its own permission, and this route is only guarded on leads:update —
  // so whether the conversion half is allowed has to be answered separately.
  const canConvert = await holdsPermission(req, "leads", "convert");
  res.json({
    lead: await leadService.changeStatus(req.orgId!, req.auth!.userId, req.params.id, body, scope, canConvert),
  });
});

/** The same conversion on its own, for a lead whose stage move skipped it. */
export const convertLead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = convertLeadSchema.parse(req.body ?? {});
  const scope = await resolveLeadWriteScope(req);
  const customer = await customerService.convertLeadToBuyer(
    req.orgId!,
    req.auth!.userId,
    req.params.id,
    { link: body.link },
    scope
  );
  res.status(201).json({ customer });
});

export const assignLead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = assignLeadSchema.parse(req.body);
  // Whether this is an assign or a reassign depends on the lead, so the route can only
  // check that the caller holds one of the two; the service decides which was needed.
  const canReassign = await holdsPermission(req, "leads", "reassign");
  res.json({
    lead: await leadService.assignLead(req.orgId!, req.auth!.userId, req.params.id, body, canReassign),
  });
});

export const listAssignments = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ assignments: await leadService.listAssignmentHistory(req.orgId!, req.params.id) });
});

export const undoAssignment = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json(await assignmentService.undoBatch(req.orgId!, req.auth!.userId, req.params.batchId));
});

export const deleteLead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = softDeleteSchema.parse(req.body);
  const scope = await resolveLeadWriteScope(req);
  await leadService.deleteLead(req.orgId!, req.auth!.userId, req.params.id, body, scope);
  res.json({ message: "Lead moved to the recycle bin" });
});

export const restoreLead = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveLeadWriteScope(req);
  res.json({ lead: await leadService.restoreLead(req.orgId!, req.auth!.userId, req.params.id, scope) });
});

export const bulkAction = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = bulkActionSchema.parse(req.body);
  const scope = await resolveLeadWriteScope(req);
  const canReassign = await holdsPermission(req, "leads", "reassign");
  res.json(await leadService.bulkAction(req.orgId!, req.auth!.userId, body, scope, canReassign));
});

export const exportLeads = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = exportLeadsQuerySchema.parse(req.query);
  const scope = await resolveLeadScope(req);
  const csv = await leadService.exportLeads(req.orgId!, query, scope);

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${csvFilename("leads")}"`);
  res.send(csv);
});

export const listActivities = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const scope = await resolveLeadScope(req);
  res.json({ activities: await leadService.listActivities(req.orgId!, req.params.leadId, scope) });
});

export const createActivity = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createActivitySchema.parse(req.body);
  // Writing to the timeline is writing to the lead, so it takes the same narrow scope as
  // an edit. Without this a sales executive could log a call against a colleague's lead by
  // its id alone — the route's `leads:update` gate never looked at whose lead it was.
  const scope = await resolveLeadWriteScope(req);
  res
    .status(201)
    .json({
      activity: await leadService.createActivity(
        req.orgId!,
        req.auth!.userId,
        req.params.leadId,
        body,
        scope
      ),
    });
});

/** The uploaded CSV as text, or a clean 400 when nothing usable arrived. */
function csvText(req: AuthenticatedRequest): string {
  const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
  if (!file?.buffer) {
    throw new ApiError(400, "No file was uploaded");
  }
  return file.buffer.toString("utf8");
}

/**
 * Reads the header row and guesses what each column is, so the mapping step starts from
 * something sensible rather than thirteen empty dropdowns.
 */
export const inspectImport = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = parseCsv(csvText(req));
  if (rows.length < 2) {
    throw new ApiError(400, "That file has no rows under its header");
  }

  const headers = rows[0].map((header) => header.trim());
  res.json({
    headers,
    mapping: importService.suggestMapping(headers),
    fields: importService.IMPORT_FIELDS,
    rowCount: rows.length - 1,
    // A few real rows so the user can see which column is which.
    preview: rows.slice(1, 6),
    maxRows: importService.MAX_IMPORT_ROWS,
  });
});

export const importLeads = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  // Options ride as a JSON string in the multipart body.
  const raw = typeof req.body?.options === "string" ? req.body.options : "{}";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ApiError(400, "Import options were not valid JSON");
  }

  const options = importOptionsSchema.parse(parsed);
  const result = await importService.importLeads(req.orgId!, req.auth!.userId, csvText(req), {
    ...options,
    mapping: options.mapping as Record<string, importService.ImportField | null>,
    defaults: {
      ...options.defaults,
      project: options.defaults.project || null,
      assignedTo: options.defaults.assignedTo || null,
    },
  });

  res.status(result.dryRun ? 200 : 201).json(result);
});
