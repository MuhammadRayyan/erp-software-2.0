"use client";

import * as React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Select } from "@/components/ui/select";
import { FormField } from "@/components/ui/form-field";
import { getActionDefinition, getEmptyCapabilities, getModuleDefinition, moduleKeys, type ModuleCapabilities, type ModuleKey } from "@/core/permissions/module-access";
import { ADMINISTRATOR_LINE, PERMISSION_PRESETS, capabilitiesForPreset, type PermissionPresetId } from "@/core/permissions/permission-presets";
import { cn } from "@/lib/cn";
import {
  PERMISSION_COLUMNS,
  allState,
  columnActions,
  columnState,
  extraActions,
  groupModules,
  isColumnOn,
  isExtraOn,
  rowState,
  sameRights,
  setAll,
  setColumn,
  setColumnForAll,
  setExtra,
  setRow,
  type PermissionColumn,
} from "./permission-matrix";

export type CopySource = { id: string; name: string; capabilities: ModuleCapabilities };

/** What a chosen role allows. */
function rightsOf(choice: string, allowedModules: readonly ModuleKey[], copySources: readonly CopySource[]): ModuleCapabilities | null {
  if (choice.startsWith("preset:")) return capabilitiesForPreset(choice.slice(7) as PermissionPresetId, allowedModules);
  const source = copySources.find((user) => `user:${user.id}` === choice);
  if (!source) return null;
  const caps = getEmptyCapabilities();
  for (const mod of allowedModules) caps[mod] = [...(source.capabilities[mod] ?? [])];
  return caps;
}

/** The role these rights are: the one chosen last, else a ready-made one; "" once a right was changed. */
export function roleOfRights(value: ModuleCapabilities, chosen: string, allowedModules: readonly ModuleKey[], copySources: readonly CopySource[]): string {
  const choices = [chosen, ...PERMISSION_PRESETS.map((preset) => `preset:${preset.id}`)];
  return choices.find((choice) => {
    const rights = rightsOf(choice, allowedModules, copySources);
    return rights && sameRights(rights, value, allowedModules);
  }) ?? "";
}

const CUSTOM = "Custom";
/** The role's name in the list of users. */
export function roleName(value: ModuleCapabilities, allowedModules: readonly ModuleKey[]): string {
  const role = roleOfRights(value, "", allowedModules, []);
  return PERMISSION_PRESETS.find((preset) => `preset:${preset.id}` === role)?.label ?? CUSTOM;
}

/**
 * What somebody may do: a role with one line on what it is for, and under
 * "Detailed rights" every right by itself. A changed right makes it Custom.
 */
export function RoleField({ id, className, role, capabilities, allowedModules, copySources, disabled, onChange }: {
  id: string;
  className?: string;
  role: "administrator" | "standard";
  capabilities: ModuleCapabilities;
  allowedModules: ModuleKey[];
  copySources: CopySource[];
  disabled?: boolean;
  /** Without `capabilities`: an administrator, whose own rights stay as they were. */
  onChange: (role: "administrator" | "standard", capabilities?: ModuleCapabilities) => void;
}) {
  const [chosen, setChosen] = React.useState("");
  const modules = moduleKeys.filter((mod) => allowedModules.includes(mod));
  const any = countEnabledModules(capabilities, modules) > 0;
  const value = role === "administrator" ? role : any ? roleOfRights(capabilities, chosen, allowedModules, copySources) || "custom" : "";
  const line = role === "administrator" ? ADMINISTRATOR_LINE : PERMISSION_PRESETS.find((preset) => `preset:${preset.id}` === value)?.line;
  return (
    <div className="space-y-4">
      <FormField label="Role" htmlFor={id} required className={className}>
        <Select
          id={id}
          ariaLabel="Role"
          value={value}
          disabled={disabled}
          onValueChange={(choice) => {
            if (choice === "administrator") return onChange(choice);
            const rights = rightsOf(choice, allowedModules, copySources);
            setChosen(choice);
            if (rights) onChange("standard", rights);
          }}
          options={[
            { value: "administrator", label: "Administrator" },
            ...PERMISSION_PRESETS.filter((preset) => countEnabledModules(capabilitiesForPreset(preset.id, allowedModules), modules)).map((preset) => ({ value: `preset:${preset.id}`, label: preset.label })),
            ...(value === "custom" ? [{ value: "custom", label: CUSTOM }] : []),
            ...copySources.map((user) => ({ value: `user:${user.id}`, label: `Same as ${user.name}` })),
          ]}
        />
        {line && <p className="mt-1.5 text-sm text-muted-foreground">{line}</p>}
      </FormField>
      {role === "standard" && (
        <details>
          <summary className="w-fit cursor-pointer text-sm font-medium text-primary">Detailed rights</summary>
          <div className="mt-3">
            <PermissionEditor value={capabilities} onChange={(next) => onChange("standard", next)} modules={modules} disabled={disabled} />
          </div>
        </details>
      )}
    </div>
  );
}

const COLUMN_LABELS: Record<PermissionColumn, { label: string; description: string }> = {
  view: getActionDefinition("view"),
  create: getActionDefinition("create"),
  edit: getActionDefinition("edit"),
  delete: getActionDefinition("delete"),
  approve: { label: "Post", description: "Post and issue records" },
  export: getActionDefinition("export"),
};

const FULL_ACCESS_DESCRIPTION = "Everything in the module";

/** Centred bare checkbox for a table cell; its accessible name is "Module: Right". */
function CellCheckbox(props: React.ComponentPropsWithoutRef<typeof Checkbox>) {
  return (
    <div className="flex items-center justify-center">
      <Checkbox {...props} />
    </div>
  );
}

/**
 * Permissions table: one row per module (grouped under short headings), one
 * column per right. "Full access" ticks a whole row; a header tick fills or
 * clears its column. Rules live in `permission-matrix.ts`.
 */
export function PermissionEditor({
  value,
  onChange,
  modules,
  disabled,
}: {
  value: ModuleCapabilities;
  onChange: (next: ModuleCapabilities) => void;
  modules: ModuleKey[];
  disabled?: boolean;
}) {
  const idBase = React.useId();
  const columns = PERMISSION_COLUMNS.filter((c) => columnState(value, modules, c) !== null);
  const colCount = columns.length + 2;
  const fullState = allState(value, modules);

  return (
    <div className="space-y-2">
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-md">
          <thead>
            <tr>
              <th scope="col">Module</th>
              <th scope="col" className="text-center!" title={FULL_ACCESS_DESCRIPTION}>
                <HeaderCell
                  label="Full access"
                  checked={fullState}
                  disabled={disabled}
                  onCheckedChange={() => onChange(setAll(value, modules, fullState !== true))}
                />
              </th>
              {columns.map((column) => {
                const state = columnState(value, modules, column) ?? false;
                return (
                  <th key={column} scope="col" className="text-center!" title={COLUMN_LABELS[column].description}>
                    <HeaderCell
                      label={COLUMN_LABELS[column].label}
                      checked={state}
                      disabled={disabled}
                      onCheckedChange={() => onChange(setColumnForAll(value, modules, column, state !== true))}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          {groupModules(modules).map((group) => (
            <tbody key={group.label}>
              <tr>
                <th scope="rowgroup" colSpan={colCount} className="static! h-auto! border-b-0! bg-surface-muted! py-1.5! text-foreground!">
                  {group.label}
                </th>
              </tr>
              {group.modules.map((mod) => {
                const label = getModuleDefinition(mod)?.label ?? mod;
                const actions = value[mod];
                const row = rowState(mod, actions);
                const rowId = `${idBase}-${mod}`;
                const extras = extraActions(mod);
                return (
                  <React.Fragment key={mod}>
                    <tr>
                      <td className="whitespace-nowrap">
                        <label htmlFor={rowId} className={cn("select-none text-foreground", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
                          {label}
                        </label>
                      </td>
                      <td>
                        <CellCheckbox
                          id={rowId}
                          aria-label={`${label}: Full access`}
                          checked={row}
                          disabled={disabled}
                          onCheckedChange={() => onChange({ ...value, [mod]: setRow(mod, row !== true) })}
                        />
                      </td>
                      {columns.map((column) => {
                        if (columnActions(mod, column).length === 0) return <td key={column} />;
                        const on = isColumnOn(mod, actions, column);
                        return (
                          <td key={column}>
                            <CellCheckbox
                              aria-label={`${label}: ${COLUMN_LABELS[column].label}`}
                              checked={on}
                              disabled={disabled}
                              onCheckedChange={() => onChange({ ...value, [mod]: setColumn(mod, actions, column, !on) })}
                            />
                          </td>
                        );
                      })}
                    </tr>
                    {extras.length > 0 && (
                      <tr>
                        <td className="h-auto! border-t-0!" />
                        <td colSpan={colCount - 1} className="h-auto! border-t-0! pb-2!">
                          <div className="flex flex-wrap gap-x-5 gap-y-1">
                            {extras.map((action) => {
                              const definition = getActionDefinition(action);
                              const on = isExtraOn(mod, actions, action);
                              return (
                                <CheckboxField
                                  key={action}
                                  id={`${rowId}-${action}`}
                                  aria-label={`${label}: ${definition.label}`}
                                  checked={on}
                                  disabled={disabled}
                                  onCheckedChange={() => onChange({ ...value, [mod]: setExtra(mod, actions, action, !on) })}
                                  label={<span title={definition.description}>{definition.label}</span>}
                                />
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
      <p className="text-xs text-muted-foreground">{ADMIN_ONLY_NOTE}</p>
    </div>
  );
}

/**
 * What stays with administrators whatever the table says (checked on the server:
 * users page and membership actions, business profile, tax actions, currency
 * actions, closing the books, email connection).
 */
const ADMIN_ONLY_NOTE =
  "Only administrators can manage users, the business details, VAT settings and filing, currencies, closing the books and the email connection.";

function HeaderCell({
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  checked: boolean | "indeterminate";
  disabled?: boolean;
  onCheckedChange: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-1 py-1.5">
      <span className="whitespace-nowrap">{label}</span>
      <Checkbox aria-label={`All modules: ${label}`} checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export function countEnabledModules(capabilities: ModuleCapabilities | undefined, modules: ModuleKey[]) {
  return modules.filter((m) => (capabilities?.[m]?.length ?? 0) > 0).length;
}
