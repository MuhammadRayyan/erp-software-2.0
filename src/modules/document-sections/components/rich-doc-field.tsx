"use client";

import * as React from "react";
import { EditorContent, Mark, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Baseline, Bold, List, ListOrdered, RemoveFormatting, Underline } from "lucide-react";
import { cn } from "@/lib/cn";
import { sanitizeRichDoc, type RichDoc } from "../rich-text";

/** One highlight colour, printed in red on the PDF (e.g. a freight-cost warning). */
const Accent = Mark.create({
  name: "accent",
  parseHTML: () => [{ tag: "span[data-accent]" }],
  renderHTML: () => ["span", { "data-accent": "", class: "text-danger" }, 0],
});

/**
 * Word pastes list items as paragraphs with a typed "·" or "1." and tab
 * spacing (marked mso-list). Turn runs of them into real bulleted or
 * numbered lists so they print as lists.
 */
export function wordListsToHtml(html: string): string {
  if (!/mso-list|MsoListParagraph/i.test(html) || typeof DOMParser === "undefined") return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const isListItem = (element: Element) => element.tagName === "P" && (/MsoListParagraph/i.test(element.className) || /mso-list:\s*l\d/i.test(element.getAttribute("style") ?? ""));
  let list: HTMLElement | null = null;
  for (const element of Array.from(doc.body.querySelectorAll("p"))) {
    if (!isListItem(element)) {
      list = null;
      continue;
    }
    const markerSpan = Array.from(element.querySelectorAll("span")).find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") ?? ""));
    const marker = (markerSpan?.textContent ?? "").replace(/\s|\u00a0/g, "");
    markerSpan?.remove();
    const ordered = /^[0-9a-z]{1,3}[.)]$/i.test(marker);
    const tag = ordered ? "OL" : "UL";
    const previous = element.previousElementSibling;
    if (!list || previous !== list || list.tagName !== tag) {
      list = doc.createElement(tag.toLowerCase());
      element.before(list);
    }
    const item = doc.createElement("li");
    const paragraph = doc.createElement("p");
    paragraph.innerHTML = element.innerHTML.replace(/^(\s|&nbsp;|\u00a0)+/, "");
    item.append(paragraph);
    list.append(item);
    element.remove();
  }
  return doc.body.innerHTML;
}

function ToolbarButton({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      // Keep the editor's selection when the toolbar is clicked.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active && "bg-accent text-accent-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor, label }: { editor: Editor; label: string }) {
  const is = (name: string) => editor.isActive(name);
  return (
    <div role="toolbar" aria-label={`${label} formatting`} className="flex items-center gap-0.5 border-b border-border bg-surface px-1 py-0.5">
      <ToolbarButton label="Bold" active={is("bold")} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton label="Underline" active={is("underline")} onClick={() => editor.chain().focus().toggleUnderline().run()}>
        <Underline className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton label="Red text" active={is("accent")} onClick={() => editor.chain().focus().toggleMark("accent").run()}>
        <Baseline className="size-3.5 text-danger" />
      </ToolbarButton>
      <span className="mx-1 h-3.5 w-px bg-border" aria-hidden="true" />
      <ToolbarButton label="Bulleted list" active={is("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <List className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton label="Numbered list" active={is("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListOrdered className="size-3.5" />
      </ToolbarButton>
      <span className="mx-1 h-3.5 w-px bg-border" aria-hidden="true" />
      <ToolbarButton label="Clear formatting" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>
        <RemoveFormatting className="size-3.5" />
      </ToolbarButton>
    </div>
  );
}

/**
 * A compact formatted-text box (bold, underline, red, lists). Pasting from
 * Word keeps bullets and bold; anything the PDF cannot draw is dropped.
 */
export function RichDocField({
  value,
  onChange,
  ariaLabel,
  id,
  disabled,
  autoFocus,
  className,
}: {
  /** Initial value; later changes are ignored (remount with a key to reset). */
  value: RichDoc | null;
  onChange: (value: RichDoc | null) => void;
  ariaLabel: string;
  id?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
}) {
  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    autofocus: autoFocus ? "end" : false,
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        strike: false,
        italic: false,
        link: false,
      }),
      Accent,
    ],
    content: value ?? "",
    editorProps: {
      transformPastedHTML: wordListsToHtml,
      attributes: {
        ...(id ? { id } : {}),
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel,
        class: "rich-text-content min-h-16 px-3 py-2 text-sm leading-6 text-foreground outline-none",
      },
    },
    onUpdate: ({ editor: current }) => onChangeRef.current(current.isEmpty ? null : sanitizeRichDoc(current.getJSON())),
  });

  // The label follows the section title as it is typed.
  React.useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dom.setAttribute("aria-label", ariaLabel);
  }, [editor, ariaLabel]);

  // Re-render on every transaction so the toolbar shows the current formatting.
  const [, forceRender] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(() => {
    if (!editor) return;
    editor.on("transaction", forceRender);
    return () => {
      editor.off("transaction", forceRender);
    };
  }, [editor]);

  return (
    <div className={cn("overflow-hidden rounded-md border border-border-strong bg-surface-raised transition-colors focus-within:ring-2 focus-within:ring-ring", className)}>
      {editor && !editor.isDestroyed && !disabled ? <Toolbar editor={editor} label={ariaLabel} /> : null}
      {editor ? <EditorContent editor={editor} /> : <div className="min-h-16 px-3 py-2" />}
    </div>
  );
}
