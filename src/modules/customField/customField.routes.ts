import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { requirePermission } from "../../middleware/permission";
import { requireOrgContext, tenantContext } from "../../middleware/tenantContext";
import { createField, deleteField, listFields, reorderFields, updateField } from "./customField.controller";

const router = Router();

router.use(requireAuth, tenantContext, requireOrgContext);

// Anyone in the org needs the definitions to render a form; defining them is a settings action.
router.get("/", listFields);
router.post("/", requirePermission("settings", "update"), createField);
router.put("/reorder", requirePermission("settings", "update"), reorderFields);
router.put("/:id", requirePermission("settings", "update"), updateField);
router.delete("/:id", requirePermission("settings", "update"), deleteField);

export default router;
