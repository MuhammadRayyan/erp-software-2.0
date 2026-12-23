"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { fontFaceCss } from "./fonts";
import { SPACE_ABOVE_MAX, belongsOn, layoutCss, renderBlockList, spaceAboveOf, type LayoutContext, type LayoutItem } from "./layout-html";
import { morphInnerHtml } from "./morph-dom";
import { PageSheet } from "./page-sheet";
import { PART_LABELS, PART_TYPES, expandItemOnPage, isHidden, isPartType, itemId, itemLabel, pagePlan, partOnPage, type PartType } from "./parts";
import { withoutSpaceAbove } from "./spacing";

/**
 * The Simple editor's A4 page: every visible top-level item drawn as it
 * prints (parts expanded into their blocks), click to select, a small bar on
 * the selected item (move, drag, hide, or delete a free block), hidden
 * items as chips under the page and an Add menu for missing parts. The
 * space above an item shows as a strip over it; the handle on the strip's
 * lower edge drags it taller or shorter (arrow keys too).
 *
 * The page is drawn in a shadow root: the app's own CSS (image display,
 * table and heading resets, dark mode colours) cannot reach it, so it looks
 * like the paper view and the PDF.
 */

export { itemId };

/** What the Add menu offers: a part missing from the page, or a free block. */
export type AddChoice = { key: string; label: string; type: string; props?: Record<string, unknown> };

export function addChoices(content: LayoutItem[]): AddChoice[] {
  const present = new Set(content.map((item) => (item.type === "SectionsPart" ? `SectionsPart:${item.props?.placement === "below" ? "below" : "above"}` : item.type)));
  const parts = PART_TYPES.flatMap((type: PartType): AddChoice[] => {
    if (type === "SectionsPart") {
      return (["above", "below"] as const)
        .filter((placement) => !present.has(`SectionsPart:${placement}`))
        .map((placement) => ({ key: `SectionsPart:${placement}`, label: placement === "above" ? "Sections above the lines" : "Sections below the lines", type, props: { placement } }));
    }
    // A part prints once (a Totals block placed in Advanced counts as the totals).
    return present.has(type) || partOnPage(content, type) > 0 ? [] : [{ key: type, label: PART_LABELS[type], type }];
  });
  return [...parts, { key: "Text", label: "Text", type: "Text" }, { key: "Spacer", label: "Space or line", type: "Spacer" }];
}

const CANVAS_CSS = `
:host{all:initial;display:block}
.c-wrap{position:relative;width:794px;margin:0 auto;box-shadow:0 1px 3px rgba(15,23,42,.14);user-select:none}
.c-item{position:relative;cursor:pointer;outline:1px dashed transparent;outline-offset:3px;border-radius:2px}
.c-item:hover{outline-color:color-mix(in srgb,var(--primary,#356fd0) 45%,transparent)}
.c-item.c-selected{outline:2px solid var(--primary,#356fd0)}
.c-item.c-dragging{opacity:.35}
.c-tools{position:absolute;top:-33px;right:-6px;display:none;align-items:center;gap:1px;background:#fff;border:1px solid #d1d5db;border-radius:6px;padding:2px 4px;z-index:5;font:12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#374151;box-shadow:0 1px 3px rgba(0,0,0,.12);white-space:nowrap}
.c-item:hover>.c-tools,.c-item.c-selected>.c-tools,.c-item:focus-within>.c-tools{display:flex}
.c-tools button{display:grid;place-items:center;width:24px;height:24px;border:0;background:none;border-radius:4px;cursor:pointer;color:inherit;padding:0}
.c-tools button:hover{background:#f3f4f6}
.c-tools button:disabled{opacity:.35;cursor:default;background:none}
.c-tools button:focus-visible{outline:2px solid var(--ring,#4b7fd2);outline-offset:0}
.c-tools .c-grip{cursor:grab;touch-action:none}
.c-name{padding:0 6px 0 3px;font-weight:600}
.c-drop{position:absolute;left:12px;right:12px;height:0;border-top:3px solid var(--primary,#356fd0);border-radius:2px;pointer-events:none;z-index:6}
.c-item .l-empty{font-family:system-ui,sans-serif}
.c-item:hover>.c-gap,.c-item.c-selected>.c-gap,.c-gap.c-gap-moving{background:repeating-linear-gradient(-45deg,transparent 0 5px,color-mix(in srgb,var(--primary,#356fd0) 12%,transparent) 5px 10px)}
.c-gap-handle{position:absolute;left:50%;width:44px;height:8px;margin:-4px 0 0 -22px;padding:0;border:0;border-radius:4px;background:var(--primary,#356fd0);opacity:0;cursor:ns-resize;touch-action:none;z-index:4}
.c-item:hover>.c-gap-handle,.c-item.c-selected>.c-gap-handle,.c-gap-handle:focus-visible,.c-gap-handle.c-gap-moving{opacity:.75}
.c-gap-handle:focus-visible{outline:2px solid var(--ring,#4b7fd2);outline-offset:1px}
`;

/** Canvas pixels to points (the page is drawn at 96 dpi: 1 px = 0.75 pt). */
const PT_PER_PX = 0.75;
const clampGap = (value: number) => Math.min(SPACE_ABOVE_MAX, Math.max(0, Math.round(value)));

type Visible = { item: LayoutItem; id: string };

/** A part's printed HTML, changed in place on each edit: an unchanged logo or line is left as it is, so nothing blinks. */
function MorphHtml({ html }: { html: string }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (element.current) morphInnerHtml(element.current, html);
  }, [html]);
  return <div ref={element} />;
}

export function SimpleCanvas({
  content,
  context,
  selected,
  onSelect,
  onStep,
  onReorder,
  onHide,
  onShow,
  onDelete,
  onAdd,
  onSpaceAbove,
}: {
  content: LayoutItem[];
  context: LayoutContext;
  /** The selected item's id, or "page". */
  selected: string;
  onSelect: (id: string) => void;
  onStep: (id: string, direction: -1 | 1) => void;
  /** Moves an item before another visible item (null: after the last one). */
  onReorder: (id: string, beforeId: string | null) => void;
  onHide: (id: string) => void;
  onShow: (id: string) => void;
  onDelete: (id: string) => void;
  onAdd: (choice: AddChoice) => void;
  /** Sets the space above an item (pt), when a drag of its handle ends or a key moves it. */
  onSpaceAbove: (id: string, value: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [shadow, setShadow] = useState<ShadowRoot | null>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (element) setShadow(element.shadowRoot ?? element.attachShadow({ mode: "open" }));
  }, []);

  const all = content.map((item, index) => ({ item, id: itemId(item, index) }));
  // Where the totals print is decided for the whole page, as in print.
  const plan = pagePlan(content);
  const visible: Visible[] = all.filter(({ item }) => !isHidden(item) && belongsOn(item, context));
  const hidden = all.filter(({ item }) => isHidden(item) && belongsOn(item, context));

  // Dragging an item by its handle: the drop line shows where it lands.
  const wrap = useRef<HTMLDivElement>(null);
  const elements = useRef(new Map<string, HTMLDivElement>());
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ index: number; top: number } | null>(null);

  function dropAt(clientY: number) {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return null;
    const rects = visible.map(({ id }) => elements.current.get(id)?.getBoundingClientRect()).filter((rect): rect is DOMRect => Boolean(rect));
    if (!rects.length) return null;
    let index = rects.findIndex((rect) => clientY < rect.top + rect.height / 2);
    if (index === -1) index = rects.length;
    const top = index < rects.length ? rects[index].top - 6 : rects[rects.length - 1].bottom + 4;
    return { index, top: top - box.top };
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(id);
    onSelect(id);
    setDrop(dropAt(event.clientY));
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging) return;
    // Near the window's edges the page scrolls, so a long page can be crossed.
    if (event.clientY < 70) window.scrollBy(0, -14);
    else if (event.clientY > window.innerHeight - 50) window.scrollBy(0, 14);
    setDrop(dropAt(event.clientY));
  }

  // Dragging the space above an item: drawn from here while the pointer is down, set once when it is let go.
  const [gapDrag, setGapDrag] = useState<{ id: string; startY: number; start: number; value: number } | null>(null);

  function startGap(event: ReactPointerEvent<HTMLButtonElement>, id: string, value: number) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    onSelect(id);
    setGapDrag({ id, startY: event.clientY, start: value, value });
  }

  function moveGap(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!gapDrag) return;
    setGapDrag({ ...gapDrag, value: clampGap(gapDrag.start + (event.clientY - gapDrag.startY) * PT_PER_PX) });
  }

  function endGap(commit: boolean) {
    if (!gapDrag) return;
    setGapDrag(null);
    if (commit && gapDrag.value !== gapDrag.start) onSpaceAbove(gapDrag.id, gapDrag.value);
  }

  function endDrag(event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) {
    if (!dragging) return;
    const id = dragging;
    const target = commit ? dropAt(event.clientY) : null;
    setDragging(null);
    setDrop(null);
    if (!target) return;
    const from = visible.findIndex((entry) => entry.id === id);
    if (target.index === from || target.index === from + 1) return;
    onReorder(id, visible[target.index]?.id ?? null);
  }

  const page = (
    <>
      <style>{layoutCss(context.settings)}{CANVAS_CSS}</style>
      <div className="c-wrap" ref={wrap}>
        <PageSheet settings={context.settings} data={context.data} onClick={() => onSelect("page")}>
          {visible.map(({ item, id }, index) => {
            const label = itemLabel(item);
            const part = isPartType(item.type);
            const moving = gapDrag?.id === id;
            const gap = moving ? gapDrag.value : spaceAboveOf(item.props);
            return (
              <div
                key={id}
                ref={(element) => {
                  if (element) elements.current.set(id, element);
                  else elements.current.delete(id);
                }}
                data-item={label}
                className={`c-item${selected === id ? " c-selected" : ""}${dragging === id ? " c-dragging" : ""}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelect(id);
                }}
              >
                <div className="c-tools" role="toolbar" aria-label={label} onClick={(event) => event.stopPropagation()}>
                  <button
                    type="button"
                    className="c-grip"
                    aria-label={`Drag ${label}`}
                    title="Drag to move"
                    onPointerDown={(event) => startDrag(event, id)}
                    onPointerMove={moveDrag}
                    onPointerUp={(event) => endDrag(event, true)}
                    onPointerCancel={(event) => endDrag(event, false)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                        event.preventDefault();
                        onStep(id, event.key === "ArrowUp" ? -1 : 1);
                      }
                    }}
                  >
                    <GripVertical size={14} />
                  </button>
                  <span className="c-name">{label}</span>
                  <button type="button" aria-label={`Move ${label} up`} title="Move up" disabled={index === 0} onClick={() => onStep(id, -1)}>
                    <ArrowUp size={14} />
                  </button>
                  <button type="button" aria-label={`Move ${label} down`} title="Move down" disabled={index === visible.length - 1} onClick={() => onStep(id, 1)}>
                    <ArrowDown size={14} />
                  </button>
                  <button type="button" aria-label={`Hide ${label}`} title="Hide" onClick={() => onHide(id)}>
                    <EyeOff size={14} />
                  </button>
                  {part ? null : (
                    <button type="button" aria-label={`Delete ${label}`} title="Delete" onClick={() => onDelete(id)}>
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
                {gap > 0 ? <div className={`c-gap${moving ? " c-gap-moving" : ""}`} style={{ height: `${gap}pt` }} aria-hidden /> : null}
                {index > 0 ? (
                  <button
                    type="button"
                    className={`c-gap-handle${moving ? " c-gap-moving" : ""}`}
                    style={{ top: `${gap}pt` }}
                    // The handle moves with the edge it drags: down (or the down arrow) makes more space.
                    aria-label={`Space above ${label}: ${gap} pt`}
                    title={`Space above: ${gap} pt`}
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => startGap(event, id, gap)}
                    onPointerMove={moveGap}
                    onPointerUp={() => endGap(true)}
                    onPointerCancel={() => endGap(false)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      event.stopPropagation();
                      const next = clampGap(gap + (event.key === "ArrowDown" ? 1 : -1) * (event.shiftKey ? 10 : 1));
                      if (next !== gap) onSpaceAbove(id, next);
                    }}
                  />
                ) : null}
                {/* The item's space is the strip above; its blocks draw as they print. */}
                <MorphHtml html={renderBlockList(expandItemOnPage(withoutSpaceAbove(item), content, plan), context).join("")} />
              </div>
            );
          })}
        </PageSheet>
        {drop ? <div className="c-drop" style={{ top: drop.top }} /> : null}
      </div>
    </>
  );

  const choices = addChoices(content);
  return (
    <div className="space-y-3">
      {/* Fonts are declared in the document: @font-face inside a shadow root is ignored. */}
      <style>{fontFaceCss(context.settings.fontName)}</style>
      <div ref={host} className="min-h-[1123px]" data-testid="template-page">
        {shadow ? createPortal(page, shadow) : null}
      </div>
      <div className="mx-auto flex max-w-[794px] flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="sm" className="gap-1.5">
              <Plus className="size-3.5" /> Add
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {choices.map((choice, index) => (
              <div key={choice.key}>
                {index > 0 && !isPartType(choice.type) && isPartType(choices[index - 1].type) ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={() => onAdd(choice)}>{choice.label}</DropdownMenuItem>
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {hidden.length ? <span className="ml-2 text-xs text-muted-foreground">Hidden:</span> : null}
        {hidden.map(({ item, id }) => (
          <Button key={id} type="button" variant="secondary" size="sm" className="h-6 gap-1 rounded-full px-2 text-xs" onClick={() => onShow(id)}>
            <Eye className="size-3" /> {itemLabel(item)}
          </Button>
        ))}
      </div>
    </div>
  );
}
