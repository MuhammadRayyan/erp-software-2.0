"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import {
  getActionDefinition,
  getAvailableActionsForModule,
  getEmptyCapabilities,
  getModuleDefinition,
  type ActionKey,
  type ModuleCapabilities,
  type ModuleKey,
} from "@/core/permissions/module-access";
import { PERMISSION_PRESETS, capabilitiesForPreset, type PermissionPresetId } from "@/core/permissions/permission-presets";
import { cn } from "@/lib/cn";

export type CopySource = { id: string; name: string; capabilities: ModuleCapabilities };

/**
 * "Start from" picker: a ready-made role or another user's permissions.
 * Choosing one replaces the editor's selection; the admin edits from there.
 */
export function StartFromSelect({
  id,
  allowedModules,
  copySources,
  onApply,
}: {
  id: string;
  allowedModules: ModuleKey[];
  copySources: CopySource[];
  onApply: (capabilities: ModuleCapabilities) => void;
}) {
  const options = [
    ...PERMISSION_PRESETS.map((p) => ({ value: `preset:${p.id}`, label: p.label, group: "Roles" })),
    ...copySources.map((u) => ({ value: `user:${u.id}`, label: `Same as ${u.name}`, group: "Copy from a user" })),
  ];
  return (
    <Select
      id={id}
      ariaLabel="Start from"
      value=""
      onValueChange={(value) => {
        if (value.startsWith("preset:")) {
          onApply(capabilitiesForPreset(value.slice(7) as PermissionPresetId, allowedModules));
        } else if (value.startsWith("user:")) {
          const source = copySources.find((u) => u.id === value.slice(5));
          if (source) {
            const caps = getEmptyCapabilities();
            for (const m of allowedModules) caps[m] = [...(source.capabilities[m] ?? [])];
            onApply(caps);
          }
        }
      }}
      options={options}
      className="w-full sm:w-64"
    />
  );
}

/**
 * Module × action editor. Each module row has an on/off checkbox and one toggle
 * per action it supports; turning on any action also turns on View.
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
  function setModule(mod: ModuleKey, actions: ActionKey[]) {
    onChange({ ...value, [mod]: actions });
  }

  function toggleAction(mod: ModuleKey, action: ActionKey) {
    const current = value[mod] ?? [];
    if (current.includes(action)) {
      setModule(mod, action === "view" ? [] : current.filter((a) => a !== action));
    } else {
      const next = [...current, action];
      setModule(mod, next.includes("view") || !getAvailableActionsForModule(mod).includes("view") ? next : ["view", ...next]);
    }
  }

  return (
    <div className="divide-y divide-border rounded-[8px] border border-border bg-surface-raised">
      {modules.map((mod) => {
        const available = getAvailableActionsForModule(mod);
        const actions = value[mod] ?? [];
        const enabled = actions.length > 0;
        const full = available.every((a) => actions.includes(a));
        const id = `perm-${mod}`;
        return (
          <div key={mod} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4">
            <label htmlFor={id} className="flex cursor-pointer items-center gap-2.5 sm:w-52 sm:shrink-0">
              <Checkbox
                id={id}
                checked={full ? true : enabled ? "indeterminate" : false}
                disabled={disabled}
                onCheckedChange={() => setModule(mod, full ? [] : [...available])}
              />
              <span className="text-[13px] font-medium text-foreground">{getModuleDefinition(mod)?.label ?? mod}</span>
            </label>
            <div className="flex flex-1 flex-wrap gap-1.5 pl-6.5 sm:justify-end sm:pl-0">
              {available.map((action) => {
                const on = actions.includes(action);
                return (
                  <button
                    key={action}
                    type="button"
                    disabled={disabled}
                    aria-pressed={on}
                    aria-label={`${getModuleDefinition(mod)?.label ?? mod}: ${getActionDefinition(action).label}`}
                    onClick={() => toggleAction(mod, action)}
                    title={getActionDefinition(action).description}
                    className={cn(
                      "h-7 rounded-[6px] border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
                      on
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground",
                    )}
                  >
                    {getActionDefinition(action).label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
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
