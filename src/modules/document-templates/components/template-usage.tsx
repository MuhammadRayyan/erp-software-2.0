"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { setTemplateDocumentTypesAction } from "../actions";
import { TYPE_LABELS } from "../template-labels";

/**
 * Which documents a template is offered for: all of them, or only the types
 * ticked. Saved straight away; documents and defaults of types it no longer
 * covers go back to their default template.
 */
export function TemplateUsage({
  businessId,
  templateId,
  documentTypes,
  selected,
}: {
  businessId: string;
  templateId: string;
  documentTypes: string[];
  /** Types it is limited to; empty = all documents. */
  selected: string[];
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [mode, setMode] = useState<"all" | "some">(selected.length ? "some" : "all");
  const [types, setTypes] = useState<string[]>(selected);
  const [pending, setPending] = useState(false);

  async function save(next: string[]) {
    setPending(true);
    const result = await setTemplateDocumentTypesAction(businessId, templateId, next);
    setPending(false);
    if (result.error) {
      toast.error(result.error);
      return false;
    }
    router.refresh();
    return true;
  }

  async function changeMode(next: "all" | "some") {
    setMode(next);
    if (next === "all" && (await save([]))) {
      setTypes([]);
      toast.success("Used for all documents");
    }
  }

  async function toggle(type: string, checked: boolean) {
    const next = checked ? [...types, type] : types.filter((t) => t !== type);
    if (!next.length) {
      toast.error("Tick at least one document, or use it for all documents.");
      return;
    }
    const previous = types;
    setTypes(next);
    if (!(await save(next))) setTypes(previous);
  }

  return (
    <section aria-labelledby="template-usage-heading" className="mb-6 rounded-xl border border-border bg-surface p-4 shadow-xs">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="template-usage-heading" className="text-sm font-semibold text-foreground">
          Used for
        </h2>
        <SegmentedControl
          ariaLabel="Used for"
          value={mode}
          onValueChange={(next) => {
            if (canEdit && !pending) void changeMode(next);
          }}
          options={[
            { value: "all", label: "All documents" },
            { value: "some", label: "Only some documents" },
          ]}
        />
      </div>
      {mode === "some" ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {documentTypes.map((type) => (
            <CheckboxField
              key={type}
              label={TYPE_LABELS[type] ?? type}
              checked={types.includes(type)}
              disabled={!canEdit || pending}
              onCheckedChange={(checked) => void toggle(type, checked === true)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
