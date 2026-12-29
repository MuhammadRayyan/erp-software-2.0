"use client";

import { useId, useState, useTransition } from "react";
import { LayoutTemplate, LoaderCircle } from "lucide-react";
import { Select, type SelectOption } from "@/components/ui/select";
import { useActionPermission } from "@/components/permissions-provider";
import type { PermissionScope } from "@/core/permissions/module-access";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/cn";
import { changeDocumentTemplateAction } from "../actions";
import type { FieldOverrides } from "../field-overrides";
import type { PrintOptionChoices } from "../print-fields";
import type { GapChoices } from "../layout/spacing";
import { saveAnswer } from "@/lib/action-result";

type TemplateOption = { id: string; name: string; isDefault: boolean };

/** What a document page needs to offer its type's templates. */
export type DocumentTemplatePickerData = {
  businessId: string;
  documentType: string;
  documentId: string;
  module: PermissionScope | null;
  /** Nothing to print as bank details: the account without an IBAN (null: no bank account at all). Absent when there is, or the type has none. */
  bankWithoutIban?: { id: string; name: string } | null;
  templates: TemplateOption[];
  selectedId: string | null;
  /** The document's own PDF field choices (null: prints as the template). */
  fieldOverrides?: FieldOverrides | null;
  /** A hash of the settings of the template it prints with: compared with fieldOverrides.base to say "changed since". */
  templateStamp?: string | null;
  /** What the template itself shows, per print field the document can print (print-fields.ts). */
  templateFields?: Record<string, boolean>;
  /** The template's print options (row height, filling the page), each as it prints; empty for custom HTML. */
  templateOptions?: PrintOptionChoices;
  /** The template's spacing per shown part (layout/spacing.ts templateGaps); empty for custom HTML. */
  templateGaps?: GapChoices;
};

function templateOptions(templates: TemplateOption[]): SelectOption[] {
  return templates.map((template) => ({ value: template.id, label: template.name, badge: template.isDefault ? "Default" : undefined }));
}

/**
 * Template choice on a document page. Changing it re-renders the paper view,
 * and the PDF and email attachment follow it. Shown even with one template;
 * templates added in Settings → PDF templates join the list.
 */
export function DocumentTemplatePicker({ picker, className }: { picker: DocumentTemplatePickerData; className?: string }) {
  const id = useId();
  const canEdit = useActionPermission("edit", picker.module ?? undefined);
  const [value, setValue] = useState(picker.selectedId ?? "");
  const [pending, startTransition] = useTransition();

  if (picker.templates.length === 0) return null;

  function change(next: string) {
    if (!next || next === value) return;
    const previous = value;
    setValue(next);
    startTransition(async () => {
      const result = await saveAnswer(changeDocumentTemplateAction(picker.businessId, picker.documentType, picker.documentId, next));
      if (result.error) {
        setValue(previous);
        toast.error(result.error);
        return;
      }
      const name = picker.templates.find((t) => t.id === next)?.name;
      // The action re-renders the page in the same response (revalidatePath): the paper view morphs to the new template.
      toast.success(name ? `Template changed to ${name}` : "Template changed");
    });
  }

  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <label htmlFor={id} className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : <LayoutTemplate className="size-3.5" />}
        Template
      </label>
      <Select
        id={id}
        size="sm"
        options={templateOptions(picker.templates)}
        value={value}
        onValueChange={change}
        allowClear={false}
        disabled={!canEdit || pending}
        className="min-w-40"
        align="end"
      />
    </div>
  );
}
