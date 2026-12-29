"use client";

import * as React from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { getActionDefinition, getAvailableActionsForModule, getEmptyCapabilities, getModuleDefinition, type ModuleCapabilities, type ModuleKey } from "@/core/permissions/module-access";
import { PERMISSION_PRESETS, capabilitiesForPreset, type PermissionPresetId } from "@/core/permissions/permission-presets";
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

/** What a choice of "Start from" ticks. */
function startingRights(choice: string, allowedModules: readonly ModuleKey[], copySources: readonly CopySource[]): ModuleCapabilities | null {
  if (choice.startsWith("preset:")) return capabilitiesForPreset(choice.slice(7) as PermissionPresetId, allowedModules);
  const source = copySources.find((user) => `user:${user.id}` === choice);
  if (!source) return null;
  const caps = getEmptyCapabilities();
  for (const mod of allowedModules) caps[mod] = [...(source.capabilities[mod] ?? [])];
  return caps;
}

/** The role or user whose rights are ticked right now: the one chosen last, else a ready-made role; "" once a tick was changed. */
export function startedFrom(value: ModuleCapabilities, chosen: string, allowedModules: readonly ModuleKey[], copySources: readonly CopySource[]): string {
  const choices = [chosen, ...PERMISSION_PRESETS.map((preset) => `preset:${preset.id}`)];
  return choices.find((choice) => {
    const rights = startingRights(choice, allowedModules, copySources);
    return rights && sameRights(rights, value, allowedModules);
  }) ?? "";
}

/**
 * "Start from" picker: a ready-made role or another user's permissions.
 * Choosing one replaces the editor's selection; the admin edits from there.
 * It names the role until a tick is changed, then says "Custom".
 */
export function StartFromSelect({
  id,
  allowedModules,
  copySources,
  value,
  onApply,
}: {
  id: string;
  allowedModules: ModuleKey[];
  copySources: CopySource[];
  /** What is ticked now. */
  value: ModuleCapabilities;
  onApply: (capabilities: ModuleCapabilities) => void;
}) {
  const [chosen, setChosen] = React.useState("");
  const options = [
    ...PERMISSION_PRESETS.map((p) => ({ value: `preset:${p.id}`, label: p.label, group: "Roles" })),
    ...copySources.map((u) => ({ value: `user:${u.id}`, label: `Same as ${u.name}`, group: "Copy from a user" })),
  ];
  return (
    <Select
      id={id}
      ariaLabel="Start from"
      value={startedFrom(value, chosen, allowedModules, copySources)}
      placeholder={countEnabledModules(value, [...allowedModules]) ? "Custom" : undefined}
      onValueChange={(choice) => {
        const rights = startingRights(choice, allowedModules, copySources);
        setChosen(choice);
        if (rights) onApply(rights);
      }}
      options={options}
      className="w-full sm:w-64"
    />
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
 * actions, lock date, email connection, error log).
 */
const ADMIN_ONLY_NOTE =
  "Only administrators can manage users, the business profile, VAT settings and filing, currencies, the lock date, the email connection and the error log.";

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

/** Small "Select all · Clear" pair for editor headers. */
export function SelectAllClear({
  modules,
  onChange,
  disabled,
}: {
  modules: ModuleKey[];
  onChange: (next: ModuleCapabilities) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => {
          const all = getEmptyCapabilities();
          for (const m of modules) all[m] = [...getAvailableActionsForModule(m)];
          onChange(all);
        }}
      >
        Select all
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(getEmptyCapabilities())}>
        Clear
      </Button>
    </div>
  );
}

export function countEnabledModules(capabilities: ModuleCapabilities | undefined, modules: ModuleKey[]) {
  return modules.filter((m) => (capabilities?.[m]?.length ?? 0) > 0).length;
}
