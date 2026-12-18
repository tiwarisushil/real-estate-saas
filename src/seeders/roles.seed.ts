import { ALL_MODULE_ACTIONS, SYSTEM_ROLES } from "../config/permissionMatrix";
import { Role } from "../models/Role";

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  org_admin: "Organization Admin",
  sales_head: "Sales Head",
  sales_manager: "Sales Manager",
  sales_executive: "Sales Executive",
  telecaller: "Telecaller",
  marketing_manager: "Marketing Manager",
  crm_executive: "CRM Executive",
};

/** Sales executives and telecallers only see leads assigned to them. */
const OWN_ONLY_ROLES = new Set(["sales_executive", "telecaller"]);

export async function seedSystemRoles(permissionIdByKey: Map<string, string>): Promise<void> {
  for (const [slug, spec] of Object.entries(SYSTEM_ROLES)) {
    const moduleActions = spec === "*" ? ALL_MODULE_ACTIONS : spec;
    const ownOnly = OWN_ONLY_ROLES.has(slug);

    const permissions = moduleActions
      .map(({ module, action }) => {
        const id = permissionIdByKey.get(`${module}:${action}`);
        if (!id) return null;
        const needsCondition = ownOnly && module === "leads" && action !== "create";
        return { permission: id, conditions: needsCondition ? { ownOnly: true } : null };
      })
      .filter((p): p is { permission: string; conditions: { ownOnly: boolean } | null } => p !== null);

    await Role.findOneAndUpdate(
      { organization: null, slug },
      { $set: { name: ROLE_LABELS[slug] ?? slug, permissions, isSystem: true, isActive: true } },
      { upsert: true, new: true }
    );
  }

  console.log(`System roles seeded: ${Object.keys(SYSTEM_ROLES).join(", ")}`);
}
