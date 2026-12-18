import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { createEntry, deleteEntry, listVocabulary, reorderEntries, updateEntry } from "./vocabulary.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

// Reading needs no permission beyond belonging to the org: these are the labels every
// list, form and tag renders with. Editing them is a settings-level action.
router.get("/", listVocabulary);
router.post("/", requirePermission("settings", "update"), createEntry);
router.put("/reorder", requirePermission("settings", "update"), reorderEntries);
router.put("/:id", requirePermission("settings", "update"), updateEntry);
router.delete("/:id", requirePermission("settings", "update"), deleteEntry);

export default router;
