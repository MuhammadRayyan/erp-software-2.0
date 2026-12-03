"use client";

import * as React from "react";
import { Check, ChevronDown, ChevronRight, PenLine, Plus, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/toast";
import { richDocToPlainText } from "../rich-text";
import type { TermsSectionOption } from "../terms-options";
import { SECTION_LIMITS, type DocumentTermsSection } from "../sections";
import { RichDocField } from "./rich-doc-field";
import { newSectionId } from "./section-ids";

/**
 * Terms & conditions as named sections: pick one from the list (kept in
 * Settings) to add it with its default text, or "Other" for a one-off
 * section; then edit the text for this document only.
 */
export function TermsSectionsEditor({
  options,
  value,
  onChange,
}: {
  options: TermsSectionOption[];
  value: DocumentTermsSection[];
  onChange: (next: DocumentTermsSection[]) => void;
}) {
  const valueRef = React.useRef(value);
  valueRef.current = value;
  // Text edited and then removed comes back if the section is added again.
  const removed = React.useRef(new Map<string, DocumentTermsSection>());
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [focusId, setFocusId] = React.useState<string | null>(null);

  const order = new Map(options.map((option, index) => [option.id, index]));
  const sortKey = (section: DocumentTermsSection, index: number) => (section.sourceId && order.has(section.sourceId) ? order.get(section.sourceId)! : options.length + index);
  const sorted = (sections: DocumentTermsSection[]) =>
    sections.map((section, index) => ({ section, key: sortKey(section, index) })).sort((a, b) => a.key - b.key).map((entry) => entry.section);
  const added = new Set(value.map((section) => section.sourceId).filter(Boolean));

  function atLimit() {
    if (valueRef.current.length < SECTION_LIMITS.terms) return false;
    toast.error(`A document can have up to ${SECTION_LIMITS.terms} terms sections.`);
    return true;
  }

  function addOption(option: TermsSectionOption) {
    if (added.has(option.id) || atLimit()) return;
    const section = removed.current.get(option.id) ?? { id: newSectionId(), sourceId: option.id, title: option.name, body: option.defaultBody };
    setFocusId(section.id);
    onChange(sorted([...valueRef.current, section]));
  }

  function addOther() {
    if (atLimit()) return;
    const section: DocumentTermsSection = { id: newSectionId(), sourceId: null, title: "", body: null };
    setFocusId(section.id);
    onChange([...valueRef.current, section]);
  }

  function remove(section: DocumentTermsSection) {
    if (section.sourceId) removed.current.set(section.sourceId, section);
    onChange(valueRef.current.filter((entry) => entry.id !== section.id));
  }

  const update = (id: string, patch: Partial<DocumentTermsSection>) =>
    onChange(valueRef.current.map((section) => (section.id === id ? { ...section, ...patch } : section)));

  const toggleCollapsed = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section className="form-section space-y-4" aria-labelledby="terms-sections-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="terms-sections-heading" className="text-base font-semibold">
          Terms &amp; conditions
        </h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="secondary" size="sm" aria-label="Add terms section" className="gap-1.5">
              <Plus className="size-4" /> Add section <ChevronDown className="size-3.5 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
            {options.map((option) => {
              const isAdded = added.has(option.id);
              return (
                <DropdownMenuItem key={option.id} disabled={isAdded} onSelect={() => addOption(option)} className="justify-between">
                  <span className="truncate">{option.name}</span>
                  {isAdded ? <Check className="size-4 shrink-0 text-primary" aria-label="Added" /> : null}
                </DropdownMenuItem>
              );
            })}
            {options.length ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={addOther}>
              <PenLine className="size-4" /> Other
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {value.length ? (
        <div className="divide-y divide-border rounded-lg border border-border">
          {value.map((section) => {
            const isCollapsed = collapsed.has(section.id);
            const titleId = `terms-title-${section.id}`;
            const name = section.title.trim() || "section";
            const preview = isCollapsed ? richDocToPlainText(section.body).split("\n").find((line) => line.trim()) ?? "" : "";
            return (
              <div key={section.id} className="space-y-2 p-3" data-terms-section={section.title}>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(section.id)}
                    aria-expanded={!isCollapsed}
                    aria-label={isCollapsed ? `Expand ${name}` : `Collapse ${name}`}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {isCollapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                  </button>
                  <label htmlFor={titleId} className="sr-only">
                    Terms section title
                  </label>
                  <Input
                    id={titleId}
                    value={section.title}
                    autoFocus={focusId === section.id && !section.sourceId}
                    maxLength={SECTION_LIMITS.title}
                    onChange={(event) => update(section.id, { title: event.target.value })}
                    className="h-8 max-w-xs text-sm font-semibold"
                  />
                  {isCollapsed && preview ? <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{preview}</span> : <span className="flex-1" />}
                  <button
                    type="button"
                    onClick={() => remove(section)}
                    aria-label={`Remove ${name}`}
                    title="Remove"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground hover:bg-surface-muted hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-4" />
                  </button>
                </div>
                {isCollapsed ? null : (
                  <RichDocField
                    value={section.body}
                    autoFocus={focusId === section.id && Boolean(section.sourceId)}
                    ariaLabel={`${section.title.trim() || "Section"} text`}
                    onChange={(body) => update(section.id, { body })}
                    className="ml-8"
                  />
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
