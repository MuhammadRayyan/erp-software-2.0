"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Select } from "@/components/ui/select";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { setTemplateDefaultAction } from "../actions";
import { TYPE_LABELS } from "../template-labels";
import { saveAnswer } from "@/lib/action-result";

type TemplateChoice = { id: string; name: string; documentTypes: string[] };

const ALL = "*";
/** The per-type option meaning "no override" (the Select reserves "" for clearing). */
const SAME_AS_ALL = "same-as-all";

/**
 * The template new documents get: one for all documents, and optionally a
 * different one for a document type. Existing documents keep theirs.
 */
export function TemplateDefaults({
  businessId,
  documentTypes,
  templates,
  defaults,
}: {
  businessId: string;
  documentTypes: string[];
  templates: TemplateChoice[];
  /** "*" → template id, plus a type → template id for each override. */
  defaults: Record<string, string>;
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [values, setValues] = useState(defaults);
  const [pending, setPending] = useState<string | null>(null);

  async function change(scope: string, templateId: string) {
    const previous = values[scope] ?? SAME_AS_ALL;
    setValues((current) => ({ ...current, [scope]: templateId }));
    setPending(scope);
    const result = await saveAnswer(setTemplateDefaultAction(businessId, scope, templateId === SAME_AS_ALL ? null : templateId));
    setPending(null);
    if (result.error) {
      setValues((current) => ({ ...current, [scope]: previous }));
      toast.error(result.error);
      return;
    }
    toast.success("Default template changed");
    router.refresh();
  }

  const allName = templates.find((t) => t.id === values[ALL])?.name ?? "Standard";
  const forAll = templates.filter((t) => t.documentTypes.length === 0);

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-sm">
      <ul className="divide-y divide-border">
        <li className="grid items-center gap-2 px-4 py-3 sm:grid-cols-[1fr_18rem]">
          <span className="text-sm font-semibold text-foreground">All documents</span>
          <Select
            ariaLabel="Default template for all documents"
            className="w-full"
            options={forAll.map((t) => ({ value: t.id, label: t.name }))}
            value={values[ALL] ?? ""}
            onValueChange={(next) => next && change(ALL, next)}
            allowClear={false}
            disabled={!canEdit || pending === ALL}
          />
        </li>
        {documentTypes.map((type) => {
          const label = TYPE_LABELS[type] ?? type;
          const offered = templates.filter((t) => t.documentTypes.length === 0 || t.documentTypes.includes(type));
          return (
            <li key={type} className="grid items-center gap-2 px-4 py-3 sm:grid-cols-[1fr_18rem]">
              <span className="text-sm text-foreground">{label}</span>
              <Select
                ariaLabel={`Default template for ${label.toLowerCase()}`}
                className="w-full"
                options={[{ value: SAME_AS_ALL, label: `Same as all documents (${allName})` }, ...offered.map((t) => ({ value: t.id, label: t.name }))]}
                value={values[type] ?? SAME_AS_ALL}
                onValueChange={(next) => next && change(type, next)}
                allowClear={false}
                disabled={!canEdit || pending === type}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
