/** Module → allowed actions. Source of truth for seeding the Permission collection and for validation. */
export const PERMISSION_MATRIX = {
  dashboard: ["view"],
  organizations: ["create", "read", "update", "delete", "manage_subscription"],
  users: ["create", "read", "update", "delete", "activate", "deactivate"],
  roles: ["create", "read", "update", "delete", "assign_permissions"],
  projects: ["create", "read", "update", "delete", "manage_inventory"],
  properties: ["create", "read", "update", "delete", "change_status", "bulk_import", "export"],
  leads: [
    "create",
    "read",
    "read_own",
    "update",
    "delete",
    "assign",
    "reassign",
    "import",
    "export",
    "bulk_update",
    "convert",
  ],
  /** Editing the org's own pipeline vocabulary — separate from working leads day to day. */
  lead_statuses: ["manage"],
  /** Cost side of selling. Money data, so it stays off the sales-floor roles by default. */
  expenses: ["create", "read", "update", "delete"],
  customers: ["create", "read", "update", "delete", "verify_kyc"],
  site_visits: ["create", "read", "update", "cancel", "complete"],
  reports: ["view_lead_report", "view_sales_report", "view_inventory_report", "view_team_report", "export"],
  settings: ["view", "update"],
  integrations: ["read", "update", "test"],
  activity_logs: ["view"],
} as const;

export type PermissionModule = keyof typeof PERMISSION_MATRIX;
export type PermissionAction = (typeof PERMISSION_MATRIX)[PermissionModule][number];

export interface ModuleAction {
  module: PermissionModule;
  action: string;
}

export const ALL_MODULE_ACTIONS: ModuleAction[] = (Object.keys(PERMISSION_MATRIX) as PermissionModule[]).flatMap(
  (module) => PERMISSION_MATRIX[module].map((action) => ({ module, action }))
);

/** System role name -> module:action pairs it's seeded with. "*" means every permission (Super Admin bypasses checks anyway). */
export const SYSTEM_ROLES: Record<string, ModuleAction[] | "*"> = {
  super_admin: "*",
  org_admin: "*",
  sales_head: [
    ...PERMISSION_MATRIX.leads.map((action) => ({ module: "leads" as const, action })),
    ...PERMISSION_MATRIX.projects.map((action) => ({ module: "projects" as const, action })),
    ...PERMISSION_MATRIX.properties.map((action) => ({ module: "properties" as const, action })),
    ...PERMISSION_MATRIX.reports.map((action) => ({ module: "reports" as const, action })),
    ...PERMISSION_MATRIX.users.map((action) => ({ module: "users" as const, action })),
    { module: "dashboard", action: "view" },
    { module: "lead_statuses", action: "manage" },
    ...PERMISSION_MATRIX.expenses.map((action) => ({ module: "expenses" as const, action })),
    { module: "site_visits", action: "create" },
    { module: "site_visits", action: "read" },
    { module: "site_visits", action: "update" },
    { module: "site_visits", action: "cancel" },
    { module: "site_visits", action: "complete" },
    { module: "customers", action: "create" },
    { module: "customers", action: "read" },
    { module: "customers", action: "update" },
    { module: "integrations", action: "read" },
    { module: "integrations", action: "update" },
    { module: "integrations", action: "test" },
  ],
  sales_manager: [
    ...PERMISSION_MATRIX.leads.map((action) => ({ module: "leads" as const, action })),
    { module: "projects", action: "read" },
    { module: "properties", action: "read" },
    { module: "reports", action: "view_team_report" },
    { module: "reports", action: "view_lead_report" },
    { module: "dashboard", action: "view" },
    { module: "site_visits", action: "create" },
    { module: "site_visits", action: "read" },
    { module: "site_visits", action: "update" },
    { module: "site_visits", action: "complete" },
  ],
  sales_executive: [
    { module: "leads", action: "create" },
    { module: "leads", action: "read_own" },
    { module: "leads", action: "update" },
    { module: "projects", action: "read" },
    { module: "properties", action: "read" },
    { module: "dashboard", action: "view" },
    { module: "site_visits", action: "create" },
    { module: "site_visits", action: "read" },
    { module: "site_visits", action: "complete" },
  ],
  telecaller: [
    { module: "leads", action: "create" },
    { module: "leads", action: "read_own" },
    { module: "leads", action: "update" },
    { module: "dashboard", action: "view" },
  ],
  marketing_manager: [
    { module: "leads", action: "read" },
    { module: "leads", action: "import" },
    { module: "leads", action: "export" },
    { module: "reports", action: "view_lead_report" },
    { module: "dashboard", action: "view" },
    // Marketing books and reviews the campaign spend it's accountable for.
    { module: "expenses", action: "create" },
    { module: "expenses", action: "read" },
    { module: "expenses", action: "update" },
    // Marketing owns the ad platforms that feed leads in.
    { module: "integrations", action: "read" },
    { module: "integrations", action: "update" },
    { module: "integrations", action: "test" },
  ],
  crm_executive: [
    ...PERMISSION_MATRIX.leads.map((action) => ({ module: "leads" as const, action })),
    ...PERMISSION_MATRIX.customers.map((action) => ({ module: "customers" as const, action })),
    ...PERMISSION_MATRIX.site_visits.map((action) => ({ module: "site_visits" as const, action })),
    { module: "dashboard", action: "view" },
  ],
};
