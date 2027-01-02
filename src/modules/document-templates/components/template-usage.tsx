"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { ChevronDown } from "lucide-react";
import { useActionPermission } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { setTemplateDocumentTypesAction } from "../actions";
import { TYPE_LABELS } from "../template-labels";
import { saveAnswer } from "@/lib/action-result";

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
  const canEdit = useActionPermission("view");
  const [mode, setMode] = useState<"all" | "some">(selected.length ? "some" : "all");
  const [types, setTypes] = useState<string[]>(selected);
  const [pending, setPending] = useState(false);

  async function save(next: string[]) {
    setPending(true);
    const result = await saveAnswer(setTemplateDocumentTypesAction(businessId, templateId, next));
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

  const summary = types.length && mode === "some" ? types.map((t) => TYPE_LABELS[t] ?? t).join(", ") : "All documents";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary" size="sm" className="max-w-80 gap-1.5" aria-label={`Used for: ${summary}`}>
          <span className="text-muted-foreground">Used for</span>
          <span className="truncate font-medium">{summary}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[22rem] space-y-3 p-3">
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
        {mode === "some" ? (
          <div className="grid grid-cols-2 gap-2">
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
      </PopoverContent>
    </Popover>
  );
}
