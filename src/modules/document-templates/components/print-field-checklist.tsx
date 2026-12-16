"use client";

import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { cn } from "@/lib/cn";
import { fieldGroupSummaries, fieldLabel, groupLabel, groupedFields, type PrintField, type PrintGroup } from "../print-fields";

/** A small uppercase heading over a group of options (the template editor's side panel and the Fields popover). */
export function OptionGroupHeading({ children }: { children: React.ReactNode }) {
  return <h4 className="pt-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase first:pt-0">{children}</h4>;
}

type ChecklistProps = {
  fields: readonly PrintField[];
  documentType: string | null;
  checked: (key: string) => boolean;
  disabled: (key: string) => boolean;
  onChange: (key: string, on: boolean) => void;
};

/**
 * Print fields as ticks in their groups: the template's Fields list and a
 * document's Fields list. Names follow the document type (Supplier on
 * purchase documents). `collapsible`: each group folds under its heading,
 * which counts the fields it hides; the first group and groups with a change
 * (`changed`) start open.
 */
export function PrintFieldChecklist({ collapsible = false, changed, ...props }: ChecklistProps & { collapsible?: boolean; changed?: (key: string) => boolean }) {
  return collapsible ? <CollapsibleChecklist {...props} changed={changed} /> : <PlainChecklist {...props} />;
}

function FieldRows({ fields, documentType, checked, disabled, onChange, className }: ChecklistProps & { className?: string }) {
  return fields.map((field) => (
    <CheckboxField
      key={field.key}
      className={className}
      label={fieldLabel(field, documentType)}
      checked={checked(field.key)}
      disabled={disabled(field.key)}
      onCheckedChange={(value) => onChange(field.key, value === true)}
    />
  ));
}

function PlainChecklist(props: ChecklistProps) {
  return (
    <div className="space-y-3">
      {groupedFields(props.fields).map(({ group, fields }) => (
        <div key={group} className="space-y-2">
          <OptionGroupHeading>{groupLabel(group, props.documentType)}</OptionGroupHeading>
          <FieldRows {...props} fields={fields} />
        </div>
      ))}
    </div>
  );
}

function CollapsibleChecklist({ changed, ...props }: ChecklistProps & { changed?: (key: string) => boolean }) {
  const id = useId();
  const groups = fieldGroupSummaries(props.fields, props.checked, changed);
  const [open, setOpen] = useState<ReadonlySet<PrintGroup>>(() => new Set(groups.filter((entry) => entry.open).map((entry) => entry.group)));
  const toggle = (group: PrintGroup) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  return (
    <div className="divide-y divide-border">
      {groups.map(({ group, fields, hidden }) => {
        const isOpen = open.has(group);
        const regionId = `${id}-${group}`;
        return (
          <section key={group} className="py-1 first:pt-0 last:pb-0">
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={regionId}
              onClick={() => toggle(group)}
              className="flex w-full items-center gap-1.5 rounded-md py-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className={cn("size-3.5 shrink-0 transition-transform duration-150", isOpen && "rotate-90")} aria-hidden />
              <span className="flex-1 text-left">{groupLabel(group, props.documentType)}</span>
              {hidden ? <span className="font-normal tracking-normal normal-case tabular-nums">{hidden} hidden</span> : null}
            </button>
            {isOpen ? (
              <div id={regionId} role="group" aria-label={groupLabel(group, props.documentType)} className="erp-reveal space-y-1.5 pt-0.5 pb-2 pl-5">
                <FieldRows {...props} fields={fields} className="text-[13px]" />
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
