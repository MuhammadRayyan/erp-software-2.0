"use client";

import { SettingsListManager } from "@/components/settings-list-manager";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { richDocFirstLine, type RichDoc } from "../rich-text";
import type { TermsSectionSetting } from "../terms-settings-service";
import { batchSetTermsSectionSettingsActiveAction, deleteTermsSectionSettingAction, moveTermsSectionSettingAction, saveTermsSectionSettingAction } from "../actions";
import { RichDocField } from "./rich-doc-field-lazy";

type Draft = { key: string; name: string; defaultBody: RichDoc | null; defaultOn: boolean };

/** Settings → Document defaults → Terms & conditions: the sections every document can add. */
export function TermsSettingsManager({ businessId, sections }: { businessId: string; sections: TermsSectionSetting[] }) {
  return (
    <SettingsListManager<TermsSectionSetting, Draft>
      items={sections}
      getId={(section) => section.id}
      getName={(section) => section.name}
      noun={{ one: "section", many: "sections" }}
      row={(section) => ({ title: section.name, description: richDocFirstLine(section.defaultBody) || undefined })}
      isDefault={(section) => section.defaultOn}
      isActive={(section) => section.isActive}
      setActive={(ids, value) => batchSetTermsSectionSettingsActiveAction(businessId, ids, value)}
      move={(section, direction) => moveTermsSectionSettingAction(businessId, section.id, direction)}
      remove={{
        run: (section) => deleteTermsSectionSettingAction(businessId, section.id),
        description: () => "Documents that already include it keep their own copy of the text.",
      }}
      editor={{
        dialogClassName: "max-w-2xl",
        empty: () => ({ key: "new", name: "", defaultBody: null, defaultOn: false }),
        fromItem: (section) => ({ key: section.id, name: section.name, defaultBody: section.defaultBody, defaultOn: section.defaultOn }),
        validate: (draft) => (draft.name.trim() ? undefined : "Enter a name."),
        save: (draft, id) =>
          saveTermsSectionSettingAction(businessId, id, { name: draft.name, defaultBody: draft.defaultBody, defaultOn: draft.defaultOn }),
        render: (draft, setDraft) => (
          <>
            <FormField label="Name" htmlFor="terms-setting-name" required>
              <Input id="terms-setting-name" value={draft.name} maxLength={200} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
            </FormField>
            <FormField label="Default text" htmlFor="terms-setting-body">
              <RichDocField
                key={draft.key}
                id="terms-setting-body"
                ariaLabel="Default text"
                value={draft.defaultBody}
                onChange={(defaultBody) => setDraft((current) => ({ ...current, defaultBody }))}
                className="[&_.rich-text-content]:min-h-40"
              />
            </FormField>
            <CheckboxField
              checked={draft.defaultOn}
              onCheckedChange={(checked) => setDraft((current) => ({ ...current, defaultOn: checked === true }))}
              label="Include on new sales documents"
            />
          </>
        ),
      }}
    />
  );
}
