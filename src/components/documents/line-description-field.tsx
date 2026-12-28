"use client";

import * as React from "react";
import type { UseFormRegisterReturn } from "react-hook-form";
import { AutoGrowTextarea } from "@/components/ui/auto-grow-textarea";
import { textControl } from "@/components/ui/control-styles";
import { cn } from "@/lib/cn";
import type { LineEditorStart } from "@/modules/document-sections/components/rich-line-editor";
import { RichTextView } from "@/modules/document-sections/components/rich-text-view";
import { matchingLineRichDoc, type RichDoc } from "@/modules/document-sections/rich-text";
import { isListPaste } from "./grid/cells-paste";
import { LineTools, type LineTool } from "./line-tools";

type EditorModule = typeof import("@/modules/document-sections/components/rich-line-editor");
let loaded: EditorModule | null = null;
const load = () => import("@/modules/document-sections/components/rich-line-editor").then((ready) => (loaded = ready));

const FIELD = "w-full min-w-0 min-h-8 px-2 py-1.5 text-xs leading-snug";
const TYPED_LIST: { marker: RegExp; tool: LineTool }[] = [
  { marker: /^[-*•] $/, tool: "bullets" },
  { marker: /^1[.)] $/, tool: "numbers" },
];
const SHORTCUTS: Record<string, LineTool> = { b: "bold", i: "italic", u: "underline" };

/**
 * A line item's description that can be formatted. Plain text stays the
 * ordinary box; the first button, shortcut, typed "- " or pasted list turns
 * it into formatted text. The editor loads and mounts only for the line being
 * edited, so a long quote is as light as before.
 */
export function LineDescriptionField({ index, field, description, rich, invalid, onChange, onKeyDown }: {
  index: number;
  field: UseFormRegisterReturn;
  description: string;
  rich: unknown;
  invalid: boolean;
  onChange: (value: { description: string; rich: RichDoc | null }) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
}) {
  const label = `Line ${index + 1} description`;
  // Null when there is no formatting, or an item was picked or cells pasted over it.
  const doc = React.useMemo(() => (rich ? matchingLineRichDoc(rich, description) : null), [rich, description]);
  const [start, setStart] = React.useState<LineEditorStart | null>(null);
  const [focused, setFocused] = React.useState(false);
  const [editing, setEditing] = React.useState(loaded);
  const wanted = React.useRef(false);
  // Where a click landed, so the caret goes there; reached with Tab it goes to the end.
  const pointer = React.useRef<{ left: number; top: number } | undefined>(undefined);
  const place = { "data-grid-row": String(index), "data-grid-col-id": "description" };

  // A line that is formatted already opens at the first click.
  const formatted = Boolean(doc);
  React.useEffect(() => {
    if (formatted && !loaded) void load().then(setEditing);
  }, [formatted]);
  const boxRef = React.useRef<HTMLDivElement>(null);
  const textBox = () => boxRef.current?.querySelector("textarea") ?? null;

  // Something else changed the description while its editor was open (cells pasted from Excel): the new text shows, with the focus.
  const said = React.useRef(description);
  const overtaken = Boolean(start) && description !== said.current;
  React.useLayoutEffect(() => {
    if (!overtaken) return;
    setStart(null);
    requestAnimationFrame(() => {
      // Unless the person is in another field by now.
      if (document.activeElement === document.body) textBox()?.focus();
    });
  }, [overtaken]);

  /** Opens the editor, once it has loaded, unless the focus has moved on by then. */
  function open(next: () => LineEditorStart | null) {
    wanted.current = true;
    const begin = () => {
      const from = wanted.current ? next() : null;
      if (!from) return;
      said.current = "doc" in from ? description : from.text;
      setStart(from);
    };
    if (loaded) return begin();
    void load().then((ready) => {
      setEditing(ready);
      begin();
    });
  }
  function focus() {
    wanted.current = true;
    setFocused(true);
    if (!editing) void load().then(setEditing);
  }
  function blur() {
    wanted.current = false;
    setFocused(false);
  }
  /** Goes on from the plain text as it is once the editor is there, with what was just asked of it. */
  const format = (how: { tool?: LineTool; paste?: string; typed?: number }) =>
    open(() => {
      const box = textBox();
      return box && { text: box.value, from: box.selectionStart, to: box.selectionEnd, ...how };
    });

  if (start && editing) {
    return (
      <editing.RichLineEditor
        start={start}
        line={index + 1}
        className={cn("rich-text-content", textControl, FIELD, "outline-none")}
        attributes={{ ...place, ...(invalid ? { "aria-invalid": "true" } : {}) }}
        onChange={(value) => {
          said.current = value.description;
          onChange(value);
        }}
        onKey={(event, box) => {
          if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return false;
          onKeyDown({ key: event.key, shiftKey: event.shiftKey, altKey: false, ctrlKey: false, metaKey: false, currentTarget: box, target: box, preventDefault: () => event.preventDefault() } as unknown as React.KeyboardEvent);
          return true;
        }}
        onDone={() => {
          setStart(null);
          blur();
        }}
      />
    );
  }

  if (doc) {
    return (
      <div
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        tabIndex={0}
        aria-invalid={invalid}
        {...place}
        className={cn("rich-text-content cursor-text", textControl, FIELD, invalid && "border-destructive")}
        onPointerDown={(event) => { pointer.current = { left: event.clientX, top: event.clientY }; }}
        onFocus={() => {
          const at = pointer.current;
          pointer.current = undefined;
          open(() => ({ doc, at }));
        }}
        onBlur={blur}
        onKeyDown={onKeyDown}
      >
        <RichTextView doc={doc} />
      </div>
    );
  }

  return (
    <div ref={boxRef}>
      <AutoGrowTextarea
        aria-label={label}
        aria-invalid={invalid}
        {...place}
        rows={1}
        watchValue={description}
        className={cn(FIELD, invalid && "border-destructive focus-visible:ring-destructive")}
        {...field}
        onFocus={focus}
        onBlur={(event) => {
          blur();
          void field.onBlur(event);
        }}
        onChange={(event) => {
          const box = event.currentTarget;
          void field.onChange(event);
          // Formatting the text no longer has is gone for good: it must not come back when the words happen to match again.
          if (rich) onChange({ description: box.value, rich: null });
          const line = box.value.slice(0, box.selectionStart).split("\n").at(-1) ?? "";
          const list = editing && (event.nativeEvent as InputEvent).inputType === "insertText" ? TYPED_LIST.find(({ marker }) => marker.test(line)) : undefined;
          if (list) format({ tool: list.tool, typed: line.length });
        }}
        onPaste={(event) => {
          if (!isListPaste(event.clipboardData)) return;
          event.preventDefault();
          event.stopPropagation();
          format({ paste: event.clipboardData.getData("text/html") });
        }}
        onKeyDown={(event) => {
          const tool = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey ? SHORTCUTS[event.key.toLowerCase()] : undefined;
          if (tool) {
            event.preventDefault();
            format({ tool });
          } else onKeyDown(event);
        }}
      />
      {/* Plain text has no formatting to clear and no indent to take off. */}
      {focused ? <LineTools onTool={(tool) => { if (tool !== "clear" && tool !== "outdent") format({ tool }); }} /> : null}
    </div>
  );
}
