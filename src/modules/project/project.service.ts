import { Types } from "mongoose";
import { z } from "zod";
import { Lead } from "../../models/Lead";
import { Project } from "../../models/Project";
import { Property } from "../../models/Property";
import { Tower } from "../../models/Tower";
import { publicUrl, removeUpload } from "../../middleware/upload";
import { ApiError } from "../../utils/ApiError";
import { assertAllowed } from "../vocabulary/vocabulary.service";
import { slugify } from "../../utils/slugify";
import { LIVE } from "../property/property.service";
import {
  archiveProjectSchema,
  createProjectSchema,
  createTowerSchema,
  documentUploadSchema,
  imageUploadSchema,
  listProjectsQuerySchema,
  renameDocumentSchema,
  reorderImagesSchema,
  setImageTitleSchema,
  updateProjectSchema,
  updateTowerSchema,
} from "./project.validation";

async function uniqueSlug(orgId: string, name: string, excludeId?: string): Promise<string> {
  const base = slugify(name) || "project";
  let slug = base;
  let suffix = 2;
  while (
    await Project.exists({
      organization: orgId,
      slug,
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    })
  ) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  return slug;
}

/** Unit counts per project, used to decorate list and detail responses. */
async function unitStatsFor(projectIds: Types.ObjectId[]) {
  const rows = await Property.aggregate([
    { $match: { project: { $in: projectIds }, ...LIVE } },
    { $group: { _id: { project: "$project", status: "$status" }, count: { $sum: 1 } } },
  ]);

  const byProject = new Map<string, { total: number; available: number; sold: number; booked: number; reserved: number }>();
  for (const row of rows) {
    const key = row._id.project.toString();
    const entry = byProject.get(key) ?? { total: 0, available: 0, sold: 0, booked: 0, reserved: 0 };
    entry.total += row.count;
    if (row._id.status in entry) {
      (entry as unknown as Record<string, number>)[row._id.status] += row.count;
    }
    byProject.set(key, entry);
  }
  return byProject;
}

export async function listProjects(orgId: string, query: z.infer<typeof listProjectsQuerySchema>) {
  const filter: Record<string, unknown> = { organization: orgId, isActive: !query.archivedOnly };
  if (query.status) filter.status = query.status;
  // Multikey match: a project counts as this type if it carries it among its types.
  if (query.projectType) filter.projectTypes = query.projectType;
  if (query.city) filter.city = { $regex: query.city, $options: "i" };
  if (query.search) {
    filter.$or = [
      { name: { $regex: query.search, $options: "i" } },
      { city: { $regex: query.search, $options: "i" } },
      { reraNumber: { $regex: query.search, $options: "i" } },
    ];
  }

  const projects = await Project.find(filter)
    .populate("manager", "firstName lastName email")
    .sort({ createdAt: -1 })
    .lean();

  const ids = projects.map((p) => p._id);
  const [units, leadRows, towerRows] = await Promise.all([
    unitStatsFor(ids),
    Lead.aggregate([{ $match: { project: { $in: ids } } }, { $group: { _id: "$project", count: { $sum: 1 } } }]),
    Tower.aggregate([{ $match: { project: { $in: ids } } }, { $group: { _id: "$project", count: { $sum: 1 } } }]),
  ]);
  const leadsByProject = new Map(leadRows.map((r) => [r._id?.toString(), r.count]));
  const towersByProject = new Map(towerRows.map((r) => [r._id?.toString(), r.count]));

  return projects.map((project) => ({
    ...project,
    unitStats: units.get(project._id.toString()) ?? { total: 0, available: 0, sold: 0, booked: 0, reserved: 0 },
    leadCount: leadsByProject.get(project._id.toString()) ?? 0,
    towerCount: towersByProject.get(project._id.toString()) ?? 0,
  }));
}

export async function getProjectById(orgId: string, id: string) {
  const project = await Project.findOne({ _id: id, organization: orgId })
    .populate("manager", "firstName lastName email")
    .lean();
  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  const [towers, units, leadCount] = await Promise.all([
    Tower.find({ project: project._id }).sort({ block: 1, name: 1 }).lean(),
    unitStatsFor([project._id]),
    Lead.countDocuments({ project: project._id }),
  ]);

  return {
    ...project,
    towers,
    unitStats: units.get(project._id.toString()) ?? { total: 0, available: 0, sold: 0, booked: 0, reserved: 0 },
    leadCount,
    towerCount: towers.length,
  };
}

/** Project types and status must be entries this org actually configured. */
async function assertProjectVocabulary(orgId: string, body: { projectTypes?: string[]; status?: string }) {
  if (body.projectTypes) {
    // Sequential rather than parallel so the error names the first bad key rather than
    // whichever request happened to lose the race.
    for (const key of body.projectTypes) {
      await assertAllowed(orgId, "project_type", key);
    }
  }
  if (body.status) await assertAllowed(orgId, "project_status", body.status);
}

/** The same type picked twice is one type. Order is the user's, so first mention wins. */
function normaliseTypes(types: string[]): string[] {
  return Array.from(new Set(types.map((t) => t.trim()).filter(Boolean)));
}

/** Blank entries and case-only duplicates make the block picker useless — normalise on write. */
function normaliseBlocks(blocks: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of blocks) {
    const value = raw.trim();
    if (!value) continue;
    if (!seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), value);
  }
  return Array.from(seen.values());
}

export async function createProject(orgId: string, createdBy: string, body: z.infer<typeof createProjectSchema>) {
  await assertProjectVocabulary(orgId, body);
  const { manager, blocks, projectTypes, ...rest } = body;
  const project = await Project.create({
    ...rest,
    projectTypes: normaliseTypes(projectTypes),
    ...(blocks ? { blocks: normaliseBlocks(blocks) } : {}),
    manager: manager || null,
    organization: orgId,
    slug: await uniqueSlug(orgId, body.name),
    createdBy,
  });
  return project;
}

async function findProject(orgId: string, id: string) {
  const project = await Project.findOne({ _id: id, organization: orgId });
  if (!project) {
    throw new ApiError(404, "Project not found");
  }
  return project;
}

export async function updateProject(orgId: string, id: string, body: z.infer<typeof updateProjectSchema>) {
  await assertProjectVocabulary(orgId, body);
  const project = await findProject(orgId, id);

  const { manager, blocks, projectTypes, ...rest } = body;
  if (body.name && body.name !== project.name) {
    project.slug = await uniqueSlug(orgId, body.name, id);
  }
  if (projectTypes !== undefined) {
    // Same key twice is one type. Deduped on write so the stored value is what the usage
    // counts and the type filter both read back.
    project.set("projectTypes", normaliseTypes(projectTypes));
  }
  if (manager !== undefined) {
    project.manager = manager ? new Types.ObjectId(manager) : null;
  }
  if (blocks !== undefined) {
    const next = normaliseBlocks(blocks);
    // A block still holding towers or units cannot quietly disappear from the picker —
    // the records referencing it by name would be orphaned with no way to re-select it.
    const removed = (project.blocks ?? []).filter((b) => !next.includes(b));
    for (const block of removed) {
      const inUse = await Tower.countDocuments({ project: project._id, block });
      const unitsInUse = await Property.countDocuments({ project: project._id, block, ...LIVE });
      if (inUse + unitsInUse > 0) {
        throw new ApiError(409, `Block "${block}" still has ${inUse} tower(s) and ${unitsInUse} unit(s) in it`);
      }
    }
    project.blocks = next;
  }

  Object.assign(project, rest);
  await project.save();
  return getProjectById(orgId, id);
}

/** Soft delete so historical leads and units keep resolving their project. */
export async function archiveProject(
  orgId: string,
  userId: string,
  id: string,
  body: z.infer<typeof archiveProjectSchema>
) {
  const project = await findProject(orgId, id);
  if (!project.isActive) {
    throw new ApiError(409, "This project is already archived");
  }

  project.isActive = false;
  project.deletedAt = new Date();
  project.deletedBy = new Types.ObjectId(userId);
  project.deleteReason = body.reason;
  await project.save();
  return project;
}

export async function restoreProject(orgId: string, id: string) {
  const project = await findProject(orgId, id);
  if (project.isActive) {
    throw new ApiError(409, "This project is not archived");
  }
  project.isActive = true;
  project.deletedAt = null;
  project.deletedBy = null;
  project.deleteReason = undefined;
  await project.save();
  return project;
}

/* ------------------------------------------------------------------ images */

export async function addImages(
  orgId: string,
  id: string,
  files: Express.Multer.File[],
  meta: z.infer<typeof imageUploadSchema> = {}
) {
  if (files.length === 0) {
    throw new ApiError(400, "No images were uploaded");
  }
  const project = await findProject(orgId, id);
  project.images.push(
    ...files.map((file) => ({
      url: publicUrl("media", file.filename),
      // A title given at upload applies only to a single file — spreading one title across
      // a batch would label five different photos identically.
      title: files.length === 1 ? meta.title || undefined : undefined,
      // The stored filename is a UUID, so without this there is nothing readable to fall
      // back on when no title is given.
      fileName: file.originalname,
    }))
  );
  await project.save();
  return project.images;
}

/** Sets or clears one image's title. An empty title falls back to the uploaded filename. */
export async function setImageTitle(
  orgId: string,
  id: string,
  body: z.infer<typeof setImageTitleSchema>
) {
  const project = await findProject(orgId, id);
  const image = project.images.find((entry) => entry.url === body.url);
  if (!image) {
    throw new ApiError(404, "That image is not on this project");
  }
  image.title = body.title || undefined;
  await project.save();
  return project.images;
}

/** Drag-to-reorder. Only paths already on the project survive, so this cannot inject a URL. */
export async function reorderImages(orgId: string, id: string, body: z.infer<typeof reorderImagesSchema>) {
  const project = await findProject(orgId, id);
  // Keyed on url, so a reorder carries each image's title along with it rather than
  // rebuilding entries from the list of urls the client sent.
  const byUrl = new Map(project.images.map((image) => [image.url, image.toObject()]));
  const next = body.images.map((url) => byUrl.get(url)).filter((image) => image !== undefined);
  if (next.length !== project.images.length) {
    throw new ApiError(400, "The reordered list must contain exactly the project's current images");
  }
  // `set` rather than assignment: images is a mongoose DocumentArray, and overwriting it
  // with a plain array would drop the subdocument behaviour the rest of this file relies on.
  project.set("images", next);
  await project.save();
  return project.images;
}

export async function removeImage(orgId: string, id: string, url: string) {
  const project = await findProject(orgId, id);
  if (!project.images.some((image) => image.url === url)) {
    throw new ApiError(404, "That image is not on this project");
  }
  project.set(
    "images",
    project.images.filter((image) => image.url !== url).map((image) => image.toObject())
  );
  await project.save();
  await removeUpload(url);
  return project.images;
}

/* --------------------------------------------------------------- documents */

export async function addDocuments(
  orgId: string,
  id: string,
  userId: string,
  files: Express.Multer.File[],
  meta: z.infer<typeof documentUploadSchema>
) {
  if (files.length === 0) {
    throw new ApiError(400, "No files were uploaded");
  }
  const project = await findProject(orgId, id);

  project.documents.push(
    ...files.map((file) => ({
      // A custom name only makes sense for a single file; a batch keeps its own filenames.
      name: files.length === 1 && meta.name ? meta.name : file.originalname,
      // Held separately so renaming never loses what the file actually was.
      fileName: file.originalname,
      url: publicUrl("documents", file.filename),
      category: meta.category,
      mimeType: file.mimetype,
      size: file.size,
      uploadedAt: new Date(),
      uploadedBy: new Types.ObjectId(userId),
    }))
  );

  await project.save();
  return project.documents;
}

/** Renames a document. The file on disk and its original filename are untouched. */
export async function renameDocument(
  orgId: string,
  id: string,
  documentId: string,
  body: z.infer<typeof renameDocumentSchema>
) {
  const project = await findProject(orgId, id);
  const document = project.documents.find((d) => String(d._id) === documentId);
  if (!document) {
    throw new ApiError(404, "That document is not on this project");
  }
  document.name = body.name;
  await project.save();
  return project.documents;
}

export async function removeDocument(orgId: string, id: string, documentId: string) {
  const project = await findProject(orgId, id);
  const document = project.documents.find((d) => String(d._id) === documentId);
  if (!document) {
    throw new ApiError(404, "That document is not on this project");
  }
  // `pull` keeps this a mongoose DocumentArray; reassigning a plain array would not.
  project.documents.pull({ _id: document._id });
  await project.save();
  removeUpload(document.url);
  return project.documents;
}

/* ------------------------------------------------------------------ towers */

async function assertProjectInOrg(orgId: string, projectId: string) {
  const project = await Project.findOne({ _id: projectId, organization: orgId }).lean();
  if (!project) {
    throw new ApiError(404, "Project not found");
  }
  return project;
}

/** A tower's block has to be one the project actually declares, or the hierarchy drifts. */
function assertBlockDeclared(projectBlocks: string[] | undefined, block: string | undefined | null) {
  if (!block) return;
  if (!(projectBlocks ?? []).includes(block)) {
    throw new ApiError(400, `"${block}" is not one of this project's blocks — add it to the project first`);
  }
}

export async function listTowers(orgId: string, projectId: string) {
  await assertProjectInOrg(orgId, projectId);
  return Tower.find({ project: projectId }).sort({ block: 1, name: 1 }).lean();
}

export async function createTower(orgId: string, projectId: string, body: z.infer<typeof createTowerSchema>) {
  const project = await assertProjectInOrg(orgId, projectId);
  assertBlockDeclared(project.blocks, body.block || null);

  const existing = await Tower.findOne({ project: projectId, name: body.name });
  if (existing) {
    throw new ApiError(409, "A tower with this name already exists in the project");
  }
  return Tower.create({ ...body, block: body.block || null, project: projectId });
}

export async function updateTower(
  orgId: string,
  projectId: string,
  towerId: string,
  body: z.infer<typeof updateTowerSchema>
) {
  const project = await assertProjectInOrg(orgId, projectId);
  if (body.block !== undefined) assertBlockDeclared(project.blocks, body.block || null);

  const update = { ...body, ...(body.block !== undefined ? { block: body.block || null } : {}) };
  const tower = await Tower.findOneAndUpdate({ _id: towerId, project: projectId }, { $set: update }, { new: true });
  if (!tower) {
    throw new ApiError(404, "Tower not found");
  }

  // Units inherit their block from the tower, so a moved tower takes its inventory with it.
  if (body.block !== undefined) {
    await Property.updateMany({ tower: tower._id }, { $set: { block: tower.block } });
  }
  return tower;
}

export async function deleteTower(orgId: string, projectId: string, towerId: string) {
  await assertProjectInOrg(orgId, projectId);
  const unitCount = await Property.countDocuments({ tower: towerId, ...LIVE });
  if (unitCount > 0) {
    throw new ApiError(409, `Cannot delete: ${unitCount} unit(s) belong to this tower`);
  }
  const tower = await Tower.findOneAndDelete({ _id: towerId, project: projectId });
  if (!tower) {
    throw new ApiError(404, "Tower not found");
  }
}
