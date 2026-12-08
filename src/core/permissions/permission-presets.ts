import {
  getAvailableActionsForModule,
  getEmptyCapabilities,
  moduleKeys,
  type ModuleCapabilities,
  type ModuleKey,
} from "./module-access";

/**
 * Ready-made starting points for a Standard user's permissions. Picking one
 * fills the permission editor; the admin can still change anything after.
 * Shared by client and server code: no server imports.
 */
export type PermissionPresetId = "sales" | "purchasing" | "accountant" | "hr" | "inventory" | "view_only";

type PresetSpec = Partial<Record<ModuleKey, "all" | "view" | readonly string[]>>;

const PRESET_SPECS: Record<PermissionPresetId, { label: string; spec: PresetSpec | "view_everything" }> = {
  sales: { label: "Sales", spec: { sales: "all", inventory: "view", projects: "view", reports: "view" } },
  purchasing: { label: "Purchasing", spec: { purchases: "all", inventory: "view", projects: "view", reports: "view" } },
  accountant: {
    label: "Accountant",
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
  hr: { label: "HR & Payroll", spec: { payroll: "all", reports: "view" } },
  inventory: { label: "Inventory", spec: { inventory: "all", sales: "view", purchases: "view" } },
  view_only: { label: "View only", spec: "view_everything" },
};

export const PERMISSION_PRESETS = (Object.keys(PRESET_SPECS) as PermissionPresetId[]).map((id) => ({
  id,
  label: PRESET_SPECS[id].label,
}));

/** Capabilities for a preset, limited to the modules this business may use. */
export function capabilitiesForPreset(id: PermissionPresetId, allowedModules: readonly ModuleKey[]): ModuleCapabilities {
  const result = getEmptyCapabilities();
  const { spec } = PRESET_SPECS[id];
  for (const mod of moduleKeys) {
    if (!allowedModules.includes(mod)) continue;
    const available = getAvailableActionsForModule(mod);
    const rule = spec === "view_everything" ? (mod === "settings" ? undefined : "view") : spec[mod];
    if (!rule) continue;
    if (rule === "all") result[mod] = [...available];
    else if (rule === "view") result[mod] = available.includes("view") ? ["view"] : [];
    else result[mod] = available.filter((a) => rule.includes(a));
  }
  return result;
}
