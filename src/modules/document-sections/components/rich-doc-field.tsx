"use client";

import * as React from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { cn } from "@/lib/cn";
import { useEditorRerender } from "@/components/ui/rich-text-toolbar";
import { sanitizeRichDoc, type RichDoc } from "../rich-text";
import { TYPED_RULES, inTable, sectionExtensions } from "./rich-doc-extensions";
import { TableHandles } from "./rich-doc-table";
import { RichDocToolbar } from "./rich-doc-toolbar";
import { makeRoomForList, pastedCells, pastedTables, wordListsToHtml } from "./rich-doc-paste";

/**
 * The one editor of text printed on documents (section text, terms). Pasting
 * from Word or Excel keeps bullets, bold and tables; anything the PDF cannot
 * draw is dropped.
 */
export function RichDocField({
  value,
  onChange,
  ariaLabel,
  id,
  disabled,
  autoFocus,
  className,
  asTable,
  onAddImages,
}: {
  /** Initial value; later changes are ignored (remount with a key to reset). */
  value: RichDoc | null;
  onChange: (value: RichDoc | null) => void;
  ariaLabel: string;
  id?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** The text prints as one table: the tables in it reach the sides of the box, as they will on the PDF. */
  asTable?: boolean;
  /** Pictures go under the text: the toolbar has a button for them. */
  onAddImages?: () => void;
}) {
  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  const frame = React.useRef<HTMLDivElement>(null);
  // What the text says now: a click that only moves the caret is not a change.
  const latest = React.useRef(JSON.stringify(value));

  const editorRef = React.useRef<Editor | null>(null);

  // One set of settings for the editor's life: new ones on a redraw would put the caret back.
  const [settings] = React.useState(() => ({
    autofocus: autoFocus ? ("end" as const) : false,
    content: value ?? "",
    editorProps: {
      transformPastedHTML: (html: string) => pastedTables(wordListsToHtml(html), Boolean(editorRef.current && inTable(editorRef.current))),
      // Null leaves the text to the editor (its types ask for a slice).
      clipboardTextParser: (text: string, _context: unknown, _plain: boolean, view: EditorView) => pastedCells(view.state.schema, text, Boolean(editorRef.current && inTable(editorRef.current))) as Slice,
      handlePaste: (view: EditorView, _event: ClipboardEvent, slice: Slice) => {
        makeRoomForList(view, slice);
        return false;
      },
      attributes: {
        ...(id ? { id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel,
        class: "rich-text-content min-h-16 px-3 py-2 text-sm leading-6 text-foreground outline-none",
      },
    },
  }));
  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: sectionExtensions,
    ...TYPED_RULES,
    ...settings,
    onUpdate: ({ editor: current }) => {
      const next = sanitizeRichDoc(current.getJSON());
      const said = JSON.stringify(next);
      if (said === latest.current) return;
      latest.current = said;
      onChangeRef.current(next);
    },
  });

  React.useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // The label follows the section title as it is typed.
  React.useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dom.setAttribute("aria-label", ariaLabel);
  }, [editor, ariaLabel]);

  useEditorRerender(editor);
  const editing = editor && !editor.isDestroyed && !disabled ? editor : null;

  return (
    <div className={cn("rounded-md border border-border-strong bg-surface-raised transition-colors focus-within:ring-2 focus-within:ring-ring", className)}>
      {editing ? <RichDocToolbar editor={editing} label={ariaLabel} onAddImages={onAddImages} className="rounded-t-md border-b border-border bg-surface" /> : null}
      <div ref={frame} className="relative" data-as-table={asTable || undefined}>
        {editor ? <EditorContent editor={editor} /> : <div className="min-h-16 px-3 py-2" />}
        {editing ? <TableHandles editor={editing} frame={frame} /> : null}
      </div>
    </div>
  );
}
