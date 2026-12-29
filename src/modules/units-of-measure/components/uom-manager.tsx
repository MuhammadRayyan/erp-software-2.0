"use client";

import { SettingsListManager } from "@/components/settings-list-manager";
import { Badge } from "@/components/ui/badge";
import { Combobox } from "@/components/ui/combobox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import type { BatchActionResult } from "@/modules/shared/batch";
import { UNECE_UNITS } from "@/modules/einvoicing/domain/codelists/generated/units";
import type { UnitOfMeasure } from "../uom-service";
import { createUnitOfMeasureAction, deleteUnitOfMeasureAction, setDefaultUnitAction, setUnitUneceCodeAction, toggleUnitOfMeasureAction } from "../actions";
import { saveAnswer } from "@/lib/action-result";

const UNECE_OPTIONS = UNECE_UNITS.map((unit) => ({ value: unit.code, label: `${unit.code} — ${unit.name}`, keywords: [unit.name] }));

type Draft = { code: string; name: string; uneceCode: string };

/** Settings → Document defaults → Units of measure. Code and name are fixed once created; the e-invoice code can change. */
export function UomManager({ businessId, units }: { businessId: string; units: UnitOfMeasure[] }) {
  async function setActive(ids: string[], active: boolean): Promise<BatchActionResult> {
    const errors: BatchActionResult["errors"] = [];
    for (const id of ids) {
      const result = await saveAnswer(toggleUnitOfMeasureAction(businessId, id, active));
      if (result.error) errors.push({ id, error: result.error });
    }
    return { successCount: ids.length - errors.length, failedCount: errors.length, errors };
  }

  return (
    <SettingsListManager<UnitOfMeasure, Draft>
      items={units}
      getId={(unit) => unit.id}
      getName={(unit) => unit.name}
      noun={{ one: "unit", many: "units" }}
      row={(unit) => ({
        title: unit.name,
        description: [unit.code, unit.uneceCode ? `E-invoice code ${unit.uneceCode}` : null].filter(Boolean).join(" · "),
        badges: unit.uneceCode ? null : <Badge tone="warning" className="text-xs">Needs e-invoice code</Badge>,
      })}
      isDefault={(unit) => unit.isDefault}
      makeDefault={(unit) => setDefaultUnitAction(businessId, unit.id)}
      isActive={(unit) => unit.isActive}
      setActive={setActive}
      remove={{
        run: (unit) => deleteUnitOfMeasureAction(businessId, unit.id),
        description: () => "A unit already used by items or documents can only be deactivated.",
      }}
      editor={{
        empty: () => ({ code: "", name: "", uneceCode: "" }),
        fromItem: (unit) => ({ code: unit.code, name: unit.name, uneceCode: unit.uneceCode ?? "" }),
        validate: (draft) => (!draft.code.trim() || !draft.name.trim() || !draft.uneceCode ? "Enter the code, name and e-invoice code." : undefined),
        save: (draft, id) =>
          id ? setUnitUneceCodeAction(businessId, id, draft.uneceCode) : createUnitOfMeasureAction(businessId, draft.code, draft.name, draft.uneceCode),
        render: (draft, setDraft, { isNew }) => (
          <>
            <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
              <FormField label="Code" htmlFor="uom-code" required>
                <Input id="uom-code" value={draft.code} disabled={!isNew} onChange={(event) => setDraft((current) => ({ ...current, code: event.target.value }))} />
              </FormField>
              <FormField label="Name" htmlFor="uom-name" required>
                <Input id="uom-name" value={draft.name} disabled={!isNew} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
              </FormField>
            </div>
            <FormField label="E-invoice code (UN/ECE)" htmlFor="uom-unece" required>
              <Combobox
                id="uom-unece"
                value={draft.uneceCode}
                onValueChange={(uneceCode) => setDraft((current) => ({ ...current, uneceCode }))}
                options={UNECE_OPTIONS}
              />
            </FormField>
          </>
        ),
      }}
    />
  );
}
