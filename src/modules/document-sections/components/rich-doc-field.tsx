"use client";

import * as React from "react";
import { EditorContent, Mark, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { BulletList } from "@tiptap/extension-bullet-list";
import { Baseline, Bold, ChevronDown, List, ListOrdered, RemoveFormatting, Underline } from "lucide-react";
import { cn } from "@/lib/cn";
import { RichTextToolbarButton, useEditorRerender } from "@/components/ui/rich-text-toolbar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { BULLET_GLYPHS, BULLET_STYLE_LABELS, BULLET_STYLES, sanitizeRichDoc, type BulletStyle, type RichDoc } from "../rich-text";

/** One highlight colour, printed in red on the PDF (e.g. a freight-cost warning). */
const Accent = Mark.create({
  name: "accent",
  parseHTML: () => [{ tag: "span[data-accent]" }],
  renderHTML: () => ["span", { "data-accent": "", class: "text-danger" }, 0],
});

/** A bullet list that keeps its bullet shape (round, arrow, square or dash). */
const StyledBulletList = BulletList.extend({
  addAttributes() {
    return {
      bulletStyle: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-bullet-style"),
        renderHTML: (attributes) => (attributes.bulletStyle ? { "data-bullet-style": attributes.bulletStyle } : {}),
      },
    };
  },
});

/** Turns the selection into a bullet list of the given shape (or restyles the list it is in). */
function applyBulletStyle(editor: Editor, style: BulletStyle) {
  const chain = editor.chain().focus();
  if (!editor.isActive("bulletList")) chain.toggleBulletList();
  chain.updateAttributes("bulletList", { bulletStyle: style === "disc" ? null : style }).run();
}

function BulletStyleMenu({ editor }: { editor: Editor }) {
  const current = (editor.getAttributes("bulletList").bulletStyle as BulletStyle | null) ?? "disc";
  const inList = editor.isActive("bulletList");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Bullet style"
          title="Bullet style"
          onMouseDown={(event) => event.preventDefault()}
          className="inline-flex h-6 w-4 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40">
        {BULLET_STYLES.map((style) => (
          <DropdownMenuItem key={style} onSelect={() => applyBulletStyle(editor, style)} className={cn(inList && current === style && "font-semibold")}>
            <span aria-hidden="true" className="w-4 text-center">{BULLET_GLYPHS[style]}</span>
            {BULLET_STYLE_LABELS[style]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Word pastes list items as paragraphs with a typed "·" or "1." and tab
 * spacing (marked mso-list). Turn runs of them into real bulleted or
 * numbered lists so they print as lists.
 */
/**
 * Word's bullet characters (from Wingdings/Symbol): Ø (➢) and arrows → arrow,
 * § (▪) and squares → square, dashes → dash; anything else is round.
 */
function wordBulletStyle(marker: string): string {
  if (/^[Ø\uf0d8➢➤>]$/.test(marker)) return "arrow";
  if (/^[§\uf0a7▪■]$/.test(marker)) return "square";
  if (/^[-–—]$/.test(marker)) return "dash";
  return "";
}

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
    const style = ordered ? "" : wordBulletStyle(marker);
    const previous = element.previousElementSibling;
    if (!list || previous !== list || list.tagName !== tag || (list.getAttribute("data-bullet-style") ?? "") !== style) {
      list = doc.createElement(tag.toLowerCase());
      if (style) list.setAttribute("data-bullet-style", style);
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

function ToolbarButton(props: Omit<React.ComponentProps<typeof RichTextToolbarButton>, "size">) {
  return <RichTextToolbarButton {...props} size="sm" />;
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
      <BulletStyleMenu editor={editor} />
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
        bulletList: false,
      }),
      StyledBulletList,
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

  useEditorRerender(editor);

  return (
    <div className={cn("overflow-hidden rounded-md border border-border-strong bg-surface-raised transition-colors focus-within:ring-2 focus-within:ring-ring", className)}>
      {editor && !editor.isDestroyed && !disabled ? <Toolbar editor={editor} label={ariaLabel} /> : null}
      {editor ? <EditorContent editor={editor} /> : <div className="min-h-16 px-3 py-2" />}
    </div>
  );
}
