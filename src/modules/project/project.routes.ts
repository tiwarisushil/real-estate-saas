import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { runUpload, uploadDocuments, uploadMedia } from "../../middleware/upload";
import {
  addDocuments,
  addImages,
  createProject,
  createTower,
  deleteProject,
  deleteTower,
  getProjectById,
  listProjects,
  listTowers,
  removeDocument,
  removeImage,
  renameDocument,
  reorderImages,
  setImageTitle,
  restoreProject,
  updateProject,
  updateTower,
} from "./project.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

router.get("/", requirePermission("projects", "read"), listProjects);
router.post("/", requirePermission("projects", "create"), createProject);
router.get("/:id", requirePermission("projects", "read"), getProjectById);
router.put("/:id", requirePermission("projects", "update"), updateProject);
// Archiving is a soft delete — the project keeps its leads, units and history.
router.delete("/:id", requirePermission("projects", "delete"), deleteProject);
router.post("/:id/restore", requirePermission("projects", "delete"), restoreProject);

router.post("/:id/images", requirePermission("projects", "update"), runUpload(uploadMedia), addImages);
router.put("/:id/images", requirePermission("projects", "update"), reorderImages);
/** Naming one image. Separate from the reorder so a rename cannot disturb the order. */
router.patch("/:id/images", requirePermission("projects", "update"), setImageTitle);
router.delete("/:id/images", requirePermission("projects", "update"), removeImage);

router.post("/:id/documents", requirePermission("projects", "update"), runUpload(uploadDocuments), addDocuments);
router.patch("/:id/documents/:documentId", requirePermission("projects", "update"), renameDocument);
router.delete("/:id/documents/:documentId", requirePermission("projects", "update"), removeDocument);

router.get("/:projectId/towers", requirePermission("projects", "read"), listTowers);
router.post("/:projectId/towers", requirePermission("projects", "manage_inventory"), createTower);
router.put("/:projectId/towers/:id", requirePermission("projects", "manage_inventory"), updateTower);
router.delete("/:projectId/towers/:id", requirePermission("projects", "manage_inventory"), deleteTower);

export default router;
