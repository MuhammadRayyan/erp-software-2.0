import {
  getAvailableActionsForModule,
  getEmptyCapabilities,
  moduleKeys,
  type ModuleCapabilities,
  type ModuleKey,
} from "./module-access";

/**
 * Ready-made roles: what a job needs and no more. Pay, profit, the bank and
 * purchase prices only where the job is about them. Choosing one sets the
 * rights in Users; what somebody has already stays until an administrator
 * changes it. Shared by client and server code: no server imports.
 */
export type PermissionPresetId = "sales" | "purchasing" | "accountant" | "hr" | "inventory" | "view_only";

type PresetSpec = Partial<Record<ModuleKey, "all" | "view" | readonly string[]>>;

const READ: readonly string[] = ["view", "export"];
const PRESET_SPECS: Record<PermissionPresetId, { label: string; line: string; spec: PresetSpec }> = {
  sales: { label: "Sales", line: "Customers, invoices, receipts and sales reports.", spec: { sales: "all", inventory: "view" } },
  purchasing: { label: "Purchasing", line: "Suppliers, bills, payments, expenses and purchase reports.", spec: { purchases: "all", inventory: "view" } },
  accountant: {
    label: "Bookkeeper",
    line: "Sales, purchases, bank, ledger, profit and the VAT return. No salaries.",
    spec: {
      sales: "all",
      purchases: "all",
      banking: "all",
      accounting: "all",
      reports: "all",
      einvoicing: ["view", "submit"],
      inventory: "view",
      projects: "view",
    },
  },
  hr: { label: "HR & payroll", line: "Employees, salaries, advances and leave.", spec: { payroll: "all" } },
  inventory: { label: "Storekeeper", line: "Stock, deliveries and goods received. No purchase prices.", spec: { inventory: "all" } },
  view_only: {
    label: "Outside accountant (read only)",
    line: "Reads and downloads everything except salaries. Changes nothing.",
    spec: { sales: READ, purchases: READ, banking: READ, projects: READ, inventory: READ, accounting: READ, reports: READ, einvoicing: READ },
  },
};
export const ADMINISTRATOR_LINE = "Everything, also users and settings.";

export const PERMISSION_PRESETS = (Object.keys(PRESET_SPECS) as PermissionPresetId[]).map((id) => ({
  id,
  label: PRESET_SPECS[id].label,
  line: PRESET_SPECS[id].line,
}));

/** Capabilities for a preset, limited to the modules this business may use. */
export function capabilitiesForPreset(id: PermissionPresetId, allowedModules: readonly ModuleKey[]): ModuleCapabilities {
  const result = getEmptyCapabilities();
  const { spec } = PRESET_SPECS[id];
  for (const mod of moduleKeys) {
    if (!allowedModules.includes(mod)) continue;
    const available = getAvailableActionsForModule(mod);
    const rule = spec[mod];
    if (!rule) continue;
    if (rule === "all") result[mod] = [...available];
    else if (rule === "view") result[mod] = available.includes("view") ? ["view"] : [];
    else result[mod] = available.filter((a) => rule.includes(a));
  }
  return result;
}
