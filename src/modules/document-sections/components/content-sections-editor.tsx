"use client";

import * as React from "react";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Columns3, Copy, Eye, EyeOff, MoreHorizontal, Plus, Table2, Text, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { isRichDocEmpty } from "../rich-text";
import { SECTION_LIMITS, type ContentSection, type SectionPlacement, type TableSection, type TextSection } from "../sections";
import { RichDocField } from "./rich-doc-field";
import { SectionTableEditor, newTableColumn, newTableRow } from "./section-table-editor";
import { newSectionId } from "./section-ids";

export function newTableSection(placement: SectionPlacement): TableSection {
  const columns = [newTableColumn(), newTableColumn()];
  return {
    id: newSectionId(),
    kind: "table",
    placement,
    title: "",
    columns,
    rows: [newTableRow(columns.length), newTableRow(columns.length)],
    numberRows: false,
    totalRow: false,
    showOnPdf: true,
  };
}

export function newTextSection(placement: SectionPlacement): TextSection {
  return { id: newSectionId(), kind: "text", placement, title: "", body: null, showAsTable: false, numberRows: false, showOnPdf: true };
}

function hasContent(section: ContentSection): boolean {
  if (section.title.trim()) return true;
  if (section.kind === "text") return !isRichDocEmpty(section.body);
  return section.columns.some((column) => column.label.trim()) || section.rows.some((row) => row.cells.some((cell) => cell.trim()));
}

/** The quiet "Add section" link that opens a choice of table or text. */
export function AddSectionButton({ onAdd, disabled }: { onAdd: (kind: "table" | "text") => void; disabled?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-primary disabled:opacity-50"
      >
        <Plus className="size-4" /> Add section
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-40">
        <DropdownMenuItem onSelect={() => onAdd("table")}>
          <Table2 className="size-4" /> Table
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAdd("text")}>
          <Text className="size-4" /> Text
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SectionCard({
  section,
  isFirst,
  isLast,
  autoFocus,
  onChange,
  onMove,
  onMoveToOtherSide,
  onDuplicate,
  onRemove,
}: {
  section: ContentSection;
  isFirst: boolean;
  isLast: boolean;
  autoFocus: boolean;
  onChange: (next: ContentSection) => void;
  onMove: (direction: -1 | 1) => void;
  onMoveToOtherSide: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const Icon = section.kind === "table" ? Table2 : Text;
  const label = section.kind === "table" ? "Table" : "Text";
  const titleId = `section-title-${section.id}`;
  const hasSetWidths = section.kind === "table" && section.columns.some((column) => column.width != null);
  return (
    <section className={cn("form-section space-y-3", !section.showOnPdf && "border-dashed")} aria-label={section.title.trim() || `${label} section`} data-section-kind={section.kind}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <label htmlFor={titleId} className="sr-only">
          Section title
        </label>
        <Input
          id={titleId}
          autoFocus={autoFocus}
          value={section.title}
          maxLength={SECTION_LIMITS.title}
          onChange={(event) => onChange({ ...section, title: event.target.value })}
          className="h-8 max-w-md text-sm font-semibold"
        />
        <span className="flex-1" />
        {section.kind === "text" ? (
          <div className="flex items-center gap-4">
            <label className="flex cursor-pointer select-none items-center gap-2 text-[13px] text-muted-foreground">
              <Checkbox
                checked={section.showAsTable}
                onCheckedChange={(checked) => onChange({ ...section, showAsTable: checked === true, numberRows: checked === true ? section.numberRows : false })}
                aria-label="Show as table"
              />
              Show as table
            </label>
            <label className={cn("flex select-none items-center gap-2 text-[13px] text-muted-foreground", section.showAsTable ? "cursor-pointer" : "cursor-not-allowed opacity-50")}>
              <Checkbox
                checked={section.numberRows}
                disabled={!section.showAsTable}
                onCheckedChange={(checked) => onChange({ ...section, numberRows: checked === true })}
                aria-label="Number rows"
              />
              Number rows
            </label>
          </div>
        ) : null}
        {!section.showOnPdf ? (
          <Badge tone="neutral" className="gap-1 text-xs">
            <EyeOff className="size-3" /> Not on PDF
          </Badge>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`${section.title.trim() || label} section options`}
            className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem disabled={isFirst} onSelect={() => onMove(-1)}>
              <ArrowUp className="size-4" /> Move up
            </DropdownMenuItem>
            <DropdownMenuItem disabled={isLast} onSelect={() => onMove(1)}>
              <ArrowDown className="size-4" /> Move down
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onMoveToOtherSide}>
              {section.placement === "above" ? <ArrowDownToLine className="size-4" /> : <ArrowUpToLine className="size-4" />}
              {section.placement === "above" ? "Move below line items" : "Move above line items"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {hasSetWidths ? (
              <DropdownMenuItem onSelect={() => section.kind === "table" && onChange({ ...section, columns: section.columns.map((column) => ({ ...column, width: null })) })}>
                <Columns3 className="size-4" /> Reset column widths
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => onChange({ ...section, showOnPdf: !section.showOnPdf })}>
              {section.showOnPdf ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              {section.showOnPdf ? "Hide on PDF" : "Show on PDF"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDuplicate}>
              <Copy className="size-4" /> Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRemove} className="text-danger focus:text-danger">
              <Trash2 className="size-4" /> Delete section
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {section.kind === "table" ? (
        <SectionTableEditor table={section} onChange={(next) => onChange(next)} />
      ) : (
        <RichDocField
          value={section.body}
          ariaLabel={`${section.title.trim() || "Section"} text`}
          onChange={(body) => onChange({ ...section, body })}
        />
      )}
    </section>
  );
}

/**
 * The custom sections of a document placed on one side of the line items.
 * All sections live in one list; each card can move up, down or across the
 * line items.
 */
export function ContentSectionCards({
  sections,
  onChange,
  placement,
  focusId,
}: {
  sections: ContentSection[];
  onChange: (next: ContentSection[]) => void;
  placement: SectionPlacement;
  /** A section just added: its title gets focus. */
  focusId?: string | null;
}) {
  const { ask, dialog } = useConfirmDialog();
  const sectionsRef = React.useRef(sections);
  sectionsRef.current = sections;
  const visible = sections.filter((section) => section.placement === placement);
  if (!visible.length) return dialog ?? null;

  const replace = (id: string, next: ContentSection) => onChange(sectionsRef.current.map((section) => (section.id === id ? next : section)));

  function move(id: string, direction: -1 | 1) {
    const all = [...sectionsRef.current];
    const group = all.filter((section) => section.placement === placement);
    const index = group.findIndex((section) => section.id === id);
    const target = group[index + direction];
    if (!target) return;
    const a = all.findIndex((section) => section.id === id);
    const b = all.findIndex((section) => section.id === target.id);
    [all[a], all[b]] = [all[b], all[a]];
    onChange(all);
  }

  function moveToOtherSide(id: string) {
    const current = sectionsRef.current.find((section) => section.id === id);
    if (!current) return;
    const others = sectionsRef.current.filter((section) => section.id !== id);
    const moved = { ...current, placement: current.placement === "above" ? "below" : "above" } as ContentSection;
    // Lands next to the line items: last of the sections above, first of those below.
    onChange(moved.placement === "above" ? [...others, moved] : [moved, ...others]);
    toast.success(moved.placement === "above" ? "Moved above the line items." : "Moved below the line items.");
  }

  function duplicate(id: string) {
    if (sectionsRef.current.length >= SECTION_LIMITS.sections) {
      toast.error(`A document can have up to ${SECTION_LIMITS.sections} sections.`);
      return;
    }
    const index = sectionsRef.current.findIndex((section) => section.id === id);
    const source = sectionsRef.current[index];
    const copy: ContentSection =
      source.kind === "table"
        ? { ...source, id: newSectionId(), columns: source.columns.map((column) => ({ ...column, id: newSectionId() })), rows: source.rows.map((row) => ({ id: newSectionId(), cells: [...row.cells] })) }
        : { ...source, id: newSectionId() };
    const next = [...sectionsRef.current];
    next.splice(index + 1, 0, copy);
    onChange(next);
  }

  function remove(id: string) {
    const section = sectionsRef.current.find((entry) => entry.id === id);
    if (!section) return;
    const drop = () => onChange(sectionsRef.current.filter((entry) => entry.id !== id));
    if (!hasContent(section)) {
      drop();
      return;
    }
    ask({
      title: "Delete section?",
      description: `"${section.title.trim() || (section.kind === "table" ? "Table" : "Text")}" and its content will be removed from this quote.`,
      confirmLabel: "Delete section",
      tone: "danger",
      onConfirm: async () => drop(),
    });
  }

  return (
    <>
      {visible.map((section, index) => (
        <SectionCard
          key={section.id}
          section={section}
          isFirst={index === 0}
          isLast={index === visible.length - 1}
          autoFocus={focusId === section.id}
          onChange={(next) => replace(section.id, next)}
          onMove={(direction) => move(section.id, direction)}
          onMoveToOtherSide={() => moveToOtherSide(section.id)}
          onDuplicate={() => duplicate(section.id)}
          onRemove={() => remove(section.id)}
        />
      ))}
      {dialog}
    </>
  );
}
