"use client";

import * as React from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { Slice } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { useEditorRerender } from "@/components/ui/rich-text-toolbar";
import { isCellsPaste } from "@/components/documents/grid/cells-paste";
import { LineTools, type LineTool } from "@/components/documents/line-tools";
import { linesToRichDoc, richDocToPlainText, sanitizeLineRichDoc, sanitizeRichDoc, type RichDoc } from "../rich-text";
import { TYPED_RULES, changeIndent, lineExtensions, toggleList } from "./rich-doc-extensions";
import { makeRoomForList, wordListsToHtml } from "./rich-doc-paste";

const mark = (name: string, run: (editor: Editor) => boolean) => ({ on: (editor: Editor) => editor.isActive(name), run });
/** What each button does (line-tools.tsx draws them). */
const TOOLS: Record<LineTool, { on?: (editor: Editor) => boolean; run: (editor: Editor) => boolean }> = {
  bold: mark("bold", (editor) => editor.chain().focus().toggleBold().run()),
  italic: mark("italic", (editor) => editor.chain().focus().toggleItalic().run()),
  underline: mark("underline", (editor) => editor.chain().focus().toggleUnderline().run()),
  red: mark("accent", (editor) => editor.chain().focus().toggleMark("accent").run()),
  bullets: mark("bulletList", (editor) => toggleList(editor, "bulletList")),
  numbers: mark("orderedList", (editor) => toggleList(editor, "orderedList")),
  outdent: { run: (editor) => changeIndent(editor, -1) },
  indent: { run: (editor) => changeIndent(editor, 1) },
  clear: { run: (editor) => editor.chain().focus().unsetAllMarks().clearNodes().run() },
};

/** How the editor starts: from the formatted text, or from a plain one with what was just asked of it. */
export type LineEditorStart =
  | { doc: RichDoc; at?: { left: number; top: number } }
  | { text: string; from: number; to: number; tool?: LineTool; paste?: string; typed?: number };

/** A place in the plain text (counted in characters, line breaks too) as a place in the editor. */
function positionIn(editor: Editor, text: string, offset: number) {
  const line = text.slice(0, offset).split("\n").length - 1;
  // Each line is a paragraph, which takes one place more than the line break it stands for.
  return Math.min(editor.state.doc.content.size - 1, 1 + offset + line);
}

/**
 * The editor of one line item's description, mounted while that line is being
 * edited. Says every change as the plain text everything else reads and the
 * formatted text (null while there is no formatting).
 */
export function RichLineEditor({ start, line, className, attributes, onChange, onKey, onDone }: {
  start: LineEditorStart;
  /** Which line it is, from 1. */
  line: number;
  className?: string;
  attributes: Record<string, string>;
  onChange: (value: { description: string; rich: RichDoc | null }) => void;
  /** The grid's own keys (Tab). True: the key was used. */
  onKey: (event: KeyboardEvent, field: HTMLElement) => boolean;
  /** The focus left the description. */
  onDone: () => void;
}) {
  const calls = React.useRef({ onChange, onKey, onDone });
  React.useEffect(() => {
    calls.current = { onChange, onKey, onDone };
  });
  const [begin] = React.useState(start);
  // One set of settings for the editor's life: new ones on a redraw would put the caret back.
  const [settings] = React.useState(() => ({
    content: "doc" in begin ? begin.doc : linesToRichDoc(begin.text),
    editorProps: {
      attributes: { ...attributes, role: "textbox", "aria-multiline": "true", "aria-label": `Line ${line} description`, class: className ?? "" },
      transformPastedHTML: wordListsToHtml,
      // Cells copied from Excel fill the grid's lines, as they do from a plain description (document-grid.tsx).
      handlePaste: (view: EditorView, event: ClipboardEvent, slice: Slice) => {
        if (isCellsPaste(event.clipboardData)) return true;
        makeRoomForList(view, slice);
        return false;
      },
      handleDOMEvents: { keydown: (view: EditorView, event: KeyboardEvent) => calls.current.onKey(event, view.dom) },
    },
  }));
  const editor = useEditor({
    // Loaded in the browser only, on focus: the editor stands in the same moment, so no typed letter is lost.
    immediatelyRender: true,
    extensions: lineExtensions,
    ...TYPED_RULES,
    ...settings,
    onUpdate: ({ editor: current }) => {
      const json = current.getJSON();
      calls.current.onChange({ description: richDocToPlainText(sanitizeRichDoc(json)), rich: sanitizeLineRichDoc(json) });
    },
    onBlur: ({ editor: current }) => {
      // Another window took the focus: it comes back to this line.
      setTimeout(() => {
        if (!current.isDestroyed && document.activeElement !== current.view.dom) calls.current.onDone();
      });
    },
  });
  useEditorRerender(editor);

  const started = React.useRef(false);
  React.useLayoutEffect(() => {
    const { view } = editor;
    // Once: a second run (React's strict mode) would turn the list off again.
    if (started.current) return view.focus();
    started.current = true;
    if ("doc" in begin) {
      const at = begin.at ? view.posAtCoords(begin.at)?.pos : undefined;
      view.dispatch(editor.state.tr.setSelection(at === undefined ? Selection.atEnd(editor.state.doc) : Selection.near(editor.state.doc.resolve(at))));
      view.focus();
      return;
    }
    const { text, from, to, tool, paste, typed = 0 } = begin;
    editor.commands.setTextSelection({ from: positionIn(editor, text, from), to: positionIn(editor, text, to) });
    view.focus();
    // A typed "- " or "1. " turned into a list: the marker itself goes.
    if (typed) editor.commands.deleteRange({ from: positionIn(editor, text, from) - typed, to: positionIn(editor, text, from) });
    if (paste) view.pasteHTML(paste);
    if (tool) TOOLS[tool].run(editor);
  }, [editor, begin]);

  return (
    <>
      <EditorContent editor={editor} />
      <LineTools
        on={Object.fromEntries(Object.entries(TOOLS).map(([tool, { on }]) => [tool, on?.(editor)]))}
        onTool={(tool) => TOOLS[tool].run(editor)}
      />
    </>
  );
}
