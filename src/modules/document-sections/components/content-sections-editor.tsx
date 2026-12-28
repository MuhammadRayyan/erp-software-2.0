"use client";

import * as React from "react";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Copy, Eye, EyeOff, GripVertical, Images, MoreHorizontal, Plus, Text, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Badge } from "@/components/ui/badge";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { moveItem } from "@/components/reorder-list-model";
import { SmoothOrder } from "@/components/smooth-order";
import { useDragReorder } from "@/components/use-drag-reorder";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { isRichDocEmpty } from "../rich-text";
import { IMAGE_LIMITS, type SectionImage } from "../section-images";
import { SECTION_LIMITS, type SectionPlacement, type TextSection } from "../sections";
import { RichDocField } from "./rich-doc-field-lazy";
import { AddImagesButton, SectionImages, useImageDrop, type ImagePlace } from "./section-images-editor";
import { newSectionId } from "../section-ids";
import { Label } from "@/components/ui/label";

export function newTextSection(placement: SectionPlacement): TextSection {
  return { id: newSectionId(), kind: "text", placement, title: "", body: null, showAsTable: false, numberRows: false, showOnPdf: true };
}

const hasContent = (section: TextSection) => Boolean(section.title.trim()) || !isRichDocEmpty(section.body) || Boolean(section.images?.length);

const ADD_SECTION =
  "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:text-primary disabled:opacity-50";

/** The quiet "Add section" link: adds a text, which can hold tables. */
export function AddSectionButton({ onAdd }: { onAdd: () => void }) {
  return (
    <button type="button" onClick={onAdd} className={ADD_SECTION}>
      <Plus className="size-4" /> Add section
    </button>
  );
}

/** "Add image section", after the sections under the line items: one for the pictures chosen. */
export const AddImagesLink = ({ onFiles }: { onFiles: (files: File[]) => void }) => <AddImagesButton className={ADD_SECTION} onFiles={onFiles} />;

/** What a card can do to the document's sections, by section id. */
type SectionActions = {
  patch: (id: string, values: Partial<TextSection>) => void;
  move: (id: string, direction: -1 | 1) => void;
  moveToOtherSide: (id: string) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
  grip: (id: string) => React.HTMLAttributes<HTMLElement>;
  addImages: (id: string, files: File[]) => void;
  changeImages: (id: string, update: (images: SectionImage[]) => SectionImage[]) => void;
  /** Puts a picture of any section into this one, before the one at `index`. */
  placeImage: (from: ImagePlace, id: string, index: number) => void;
};

type SectionCardProps = {
  section: TextSection;
  isFirst: boolean;
  isLast: boolean;
  autoFocus: boolean;
  /** Pictures on their way into this section. */
  waitingImages: number;
  actions: SectionActions;
};

/** Drawn again only when it changed itself: the form hands out new sections for every letter typed in any of them. */
const SectionCard = React.memo(function SectionCard({ section, isFirst, isLast, autoFocus, waitingImages, actions }: SectionCardProps) {
  const { id } = section;
  const onChange = (values: Partial<TextSection>) => actions.patch(id, values);
  const onFiles = (files: File[]) => actions.addImages(id, files);
  const titleId = `section-title-${section.id}`;
  const hasImages = Boolean(section.images?.length);
  // A section of pictures has no text box until one is asked for.
  const [withText, setWithText] = React.useState(section.body !== null || !(hasImages || waitingImages));
  const chooser = React.useRef<HTMLInputElement>(null);
  const drop = useImageDrop(onFiles, (from) => actions.placeImage(from, id, section.images?.length ?? 0));
  const kind = withText ? "Text" : "Images";
  const Icon = withText ? Text : Images;
  return (
    <section data-reorder-id={section.id} className={cn("form-section flex flex-col gap-3", !section.showOnPdf && "border-dashed", drop.over && "ring-2 ring-ring")} aria-label={section.title.trim() || `${kind} section`} data-section-kind={section.kind} {...drop.props}>
      <div className="flex flex-wrap items-center gap-2">
        {isFirst && isLast ? (
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <span {...actions.grip(id)} title="Drag to move" className="group/grip -m-1 shrink-0 cursor-grab touch-none p-1 text-muted-foreground">
            <Icon className="size-4 group-hover/grip:hidden" />
            <GripVertical className="hidden size-4 group-hover/grip:block" />
          </span>
        )}
        <Label htmlFor={titleId} className="sr-only">
          Section title
        </Label>
        <Input
          id={titleId}
          autoFocus={autoFocus}
          value={section.title}
          maxLength={SECTION_LIMITS.title}
          onChange={(event) => onChange({ title: event.target.value })}
          className="h-8 max-w-md text-sm font-semibold"
        />
        <span className="flex-1" />
        <div className="flex items-center gap-4">
          <CheckboxField
            className="text-[13px]"
            checked={section.showAsTable}
            onCheckedChange={(checked) => onChange({ showAsTable: checked === true, numberRows: checked === true ? section.numberRows : false })}
            label="Show as table"
          />
          {/* A table in the text has its own "Number rows"; pictures have no row to number. */}
          {!withText || section.body?.content.some((block) => block.type === "table") ? null : (
            <CheckboxField
              className="text-[13px]"
              checked={section.numberRows}
              disabled={!section.showAsTable}
              onCheckedChange={(checked) => onChange({ numberRows: checked === true })}
              label="Number rows"
            />
          )}
        </div>
        {!section.showOnPdf ? (
          <Badge tone="neutral" className="gap-1 text-xs">
            <EyeOff className="size-3" /> Not on PDF
          </Badge>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8 text-muted-foreground hover:text-foreground" aria-label={`${section.title.trim() || kind} section options`}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem disabled={isFirst} onSelect={() => actions.move(id, -1)}>
              <ArrowUp className="size-4" /> Move up
            </DropdownMenuItem>
            <DropdownMenuItem disabled={isLast} onSelect={() => actions.move(id, 1)}>
              <ArrowDown className="size-4" /> Move down
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => actions.moveToOtherSide(id)}>
              {section.placement === "above" ? <ArrowDownToLine className="size-4" /> : <ArrowUpToLine className="size-4" />}
              {section.placement === "above" ? "Move below line items" : "Move above line items"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onChange({ showOnPdf: !section.showOnPdf })}>
              {section.showOnPdf ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              {section.showOnPdf ? "Hide on PDF" : "Show on PDF"}
            </DropdownMenuItem>
            {withText ? null : (
              <DropdownMenuItem onSelect={() => { setWithText(true); onChange({ body: { type: "doc", content: [{ type: "paragraph" }] } }); }}>
                <Text className="size-4" /> Add text
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => actions.duplicate(id)}>
              <Copy className="size-4" /> Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => actions.remove(id)} className="text-danger focus:text-danger">
              <Trash2 className="size-4" /> Delete section
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {withText ? (
        <RichDocField
          value={section.body}
          asTable={section.showAsTable}
          ariaLabel={`${section.title.trim() || "Section"} text`}
          onAddImages={() => chooser.current?.click()}
          onChange={(body) => onChange({ body })}
        />
      ) : null}
      <SectionImages
        sectionId={section.id}
        images={section.images ?? []}
        waiting={waitingImages}
        only={!withText}
        // As a table the pictures are in the same frame as the text.
        className={section.showAsTable ? cn("rounded-md border border-border-strong p-3", withText && "-mt-3 rounded-t-none border-t-0") : undefined}
        chooser={chooser}
        onFiles={onFiles}
        onImages={(update) => actions.changeImages(id, update)}
        onPlace={(from, index) => actions.placeImage(from, id, index)}
      />
    </section>
  );
}, (before, now) => (Object.keys(now) as (keyof SectionCardProps)[]).every((key) => before[key] === now[key] || (key === "section" && JSON.stringify(before.section) === JSON.stringify(now.section))));

/**
 * The custom sections of a document placed on one side of the line items.
 * All sections live in one list; each card can move up, down or across the
 * line items.
 */
export function ContentSectionCards({
  sections,
  read,
  onChange: change,
  placement,
  focusId,
  images,
}: {
  sections: TextSection[];
  /** The sections with every change so far, also one that is not drawn yet. */
  read: () => TextSection[];
  onChange: (next: TextSection[]) => void;
  placement: SectionPlacement;
  /** A section just added: its title gets focus. */
  focusId?: string | null;
  /** The pictures on their way in. */
  images: { add: (sectionId: string, files: File[]) => void; waiting: Record<string, number>; left: () => number };
}) {
  const { ask, dialog } = useConfirmDialog();
  const cards = React.useRef<HTMLDivElement>(null);
  const visible = sections.filter((section) => section.placement === placement);
  /** The cards of this side in a new order; the other side's keep their places. */
  const arrange = (ids: string[]) => {
    const all = read();
    const inOrder = ids.map((id) => all.find((section) => section.id === id)!);
    change(all.map((section) => (section.placement === placement ? inOrder.shift()! : section)));
  };
  const { gripProps } = useDragReorder({ container: cards, onReorder: arrange });

  const patch = (id: string, values: Partial<TextSection>) => change(read().map((section) => (section.id === id ? { ...section, ...values } : section)));

  function placeImage(from: ImagePlace, sectionId: string, index: number) {
    const image = read().find((section) => section.id === from.sectionId)?.images?.find((entry) => entry.id === from.imageId);
    // Two copies of a section have the same pictures.
    if (!image || (from.sectionId !== sectionId && read().find((section) => section.id === sectionId)?.images?.some((entry) => entry.id === image.id))) return;
    const others = (images: SectionImage[] = []) => images.filter((entry) => entry.id !== image.id);
    change(read().map((section) => {
      if (section.id === sectionId) return { ...section, images: [...others(section.images?.slice(0, index)), image, ...others(section.images?.slice(index))] };
      return section.id === from.sectionId ? { ...section, images: others(section.images) } : section;
    }));
  }

  function move(id: string, direction: -1 | 1) {
    const ids = read().filter((section) => section.placement === placement).map((section) => section.id);
    arrange(moveItem(ids, id, ids.indexOf(id) + direction));
  }

  function moveToOtherSide(id: string) {
    const current = read().find((section) => section.id === id);
    if (!current) return;
    const others = read().filter((section) => section.id !== id);
    const moved = { ...current, placement: current.placement === "above" ? "below" : "above" } as TextSection;
    // Lands next to the line items: last of the sections above, first of those below.
    change(moved.placement === "above" ? [...others, moved] : [moved, ...others]);
    toast.success(moved.placement === "above" ? "Moved above the line items" : "Moved below the line items");
  }

  function duplicate(id: string) {
    const all = read();
    if (all.length >= SECTION_LIMITS.sections) {
      toast.error(`A document can have up to ${SECTION_LIMITS.sections} sections.`);
      return;
    }
    const index = all.findIndex((section) => section.id === id);
    if ((all[index]?.images?.length ?? 0) > images.left()) {
      toast.error(`A document can have up to ${IMAGE_LIMITS.perDocument} images.`);
      return;
    }
    const next = [...all];
    next.splice(index + 1, 0, { ...next[index], id: newSectionId() });
    change(next);
  }

  function remove(id: string) {
    const section = read().find((entry) => entry.id === id);
    if (!section) return;
    const drop = () => change(read().filter((entry) => entry.id !== id));
    if (!hasContent(section)) {
      drop();
      return;
    }
    ask({
      title: "Delete section?",
      description: `"${section.title.trim() || (section.body || !section.images?.length ? "Text" : "Images")}" and its content will be removed from this document.`,
      confirmLabel: "Delete section",
      tone: "danger",
      onConfirm: async () => drop(),
    });
  }

  // The same functions for as long as the cards stand, always doing what the last drawing says.
  const now = { patch, move, moveToOtherSide, duplicate, remove, grip: gripProps, addImages: images.add, placeImage, changeImages: (id, update) => patch(id, { images: update(read().find((entry) => entry.id === id)?.images ?? []) }) } satisfies SectionActions;
  const latest = React.useRef<SectionActions>(now);
  latest.current = now;
  const [actions] = React.useState(() => Object.fromEntries(Object.keys(now).map((key) => [key, (...values: never[]) => (latest.current[key as keyof SectionActions] as (...given: never[]) => unknown)(...values)])) as SectionActions);
  if (!visible.length) return dialog ?? null;

  return (
    <>
      <div ref={cards} className="space-y-5">
      <SmoothOrder container={cards} order={visible.map((section) => section.id).join("|")}>
      {visible.map((section, index) => (
        <SectionCard
          key={section.id}
          section={section}
          isFirst={index === 0}
          isLast={index === visible.length - 1}
          autoFocus={focusId === section.id}
          waitingImages={images.waiting[section.id] ?? 0}
          actions={actions}
        />
      ))}
      </SmoothOrder>
      </div>
      {dialog}
    </>
  );
}
