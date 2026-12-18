import { Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { AuthenticatedRequest } from "../../middleware/auth";
import { uploadedFiles } from "../../middleware/upload";
import * as projectService from "./project.service";
import {
  archiveProjectSchema,
  createProjectSchema,
  createTowerSchema,
  documentUploadSchema,
  imageUploadSchema,
  listProjectsQuerySchema,
  removeImageSchema,
  renameDocumentSchema,
  reorderImagesSchema,
  setImageTitleSchema,
  updateProjectSchema,
  updateTowerSchema,
} from "./project.validation";

export const listProjects = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const query = listProjectsQuerySchema.parse(req.query);
  res.json({ projects: await projectService.listProjects(req.orgId!, query) });
});

export const getProjectById = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ project: await projectService.getProjectById(req.orgId!, req.params.id) });
});

export const createProject = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createProjectSchema.parse(req.body);
  res.status(201).json({ project: await projectService.createProject(req.orgId!, req.auth!.userId, body) });
});

export const updateProject = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateProjectSchema.parse(req.body);
  res.json({ project: await projectService.updateProject(req.orgId!, req.params.id, body) });
});

export const deleteProject = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = archiveProjectSchema.parse(req.body);
  await projectService.archiveProject(req.orgId!, req.auth!.userId, req.params.id, body);
  res.json({ message: "Project archived" });
});

export const restoreProject = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ project: await projectService.restoreProject(req.orgId!, req.params.id) });
});

/* ------------------------------------------------------------------ images */

export const addImages = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  // Multipart, so the title arrives as a form field alongside the files.
  const meta = imageUploadSchema.parse(req.body ?? {});
  const images = await projectService.addImages(req.orgId!, req.params.id, uploadedFiles(req), meta);
  res.status(201).json({ images });
});

export const setImageTitle = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = setImageTitleSchema.parse(req.body);
  res.json({ images: await projectService.setImageTitle(req.orgId!, req.params.id, body) });
});

export const reorderImages = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = reorderImagesSchema.parse(req.body);
  res.json({ images: await projectService.reorderImages(req.orgId!, req.params.id, body) });
});

export const removeImage = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = removeImageSchema.parse(req.body);
  res.json({ images: await projectService.removeImage(req.orgId!, req.params.id, body.url) });
});

/* --------------------------------------------------------------- documents */

export const renameDocument = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = renameDocumentSchema.parse(req.body);
  const documents = await projectService.renameDocument(
    req.orgId!,
    req.params.id,
    req.params.documentId,
    body
  );
  res.json({ documents });
});

export const addDocuments = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  // Multipart text fields arrive as strings, so the schema's defaults do the coercion.
  const meta = documentUploadSchema.parse(req.body ?? {});
  const documents = await projectService.addDocuments(
    req.orgId!,
    req.params.id,
    req.auth!.userId,
    uploadedFiles(req),
    meta
  );
  res.status(201).json({ documents });
});

export const removeDocument = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ documents: await projectService.removeDocument(req.orgId!, req.params.id, req.params.documentId) });
});

/* ------------------------------------------------------------------ towers */

export const listTowers = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ towers: await projectService.listTowers(req.orgId!, req.params.projectId) });
});

export const createTower = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = createTowerSchema.parse(req.body);
  res.status(201).json({ tower: await projectService.createTower(req.orgId!, req.params.projectId, body) });
});

export const updateTower = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const body = updateTowerSchema.parse(req.body);
  res.json({ tower: await projectService.updateTower(req.orgId!, req.params.projectId, req.params.id, body) });
});

export const deleteTower = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  await projectService.deleteTower(req.orgId!, req.params.projectId, req.params.id);
  res.json({ message: "Tower deleted" });
});
