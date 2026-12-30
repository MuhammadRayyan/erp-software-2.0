"use client";

import { SettingsListManager } from "@/components/settings-list-manager";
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

/** Settings → Document defaults → Units of measure. Code and name are fixed once created; the e-invoice code can change, and is there only while e-invoicing is on. */
export function UomManager({ businessId, units, eInvoicing }: { businessId: string; units: UnitOfMeasure[]; eInvoicing: boolean }) {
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
        description: [unit.code, eInvoicing && unit.uneceCode ? `E-invoice code ${unit.uneceCode}` : null].filter(Boolean).join(" · "),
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
        canEdit: eInvoicing,
        validate: (draft) => (!draft.code.trim() || !draft.name.trim() ? "Enter the code and name." : undefined),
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
            {eInvoicing && (
              <FormField label="E-invoice code" htmlFor="uom-unece">
                <Combobox
                  id="uom-unece"
                  value={draft.uneceCode}
                  onValueChange={(uneceCode) => setDraft((current) => ({ ...current, uneceCode }))}
                  options={UNECE_OPTIONS}
                  placeholder="C62 — one"
                  allowClear
                  clearLabel="C62 — one"
                />
              </FormField>
            )}
          </>
        ),
      }}
    />
  );
}
