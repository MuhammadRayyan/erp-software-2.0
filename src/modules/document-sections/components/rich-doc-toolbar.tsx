"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Baseline, Bold, ImagePlus, IndentDecrease, IndentIncrease, Italic, List, ListOrdered, Redo2, RemoveFormatting, Strikethrough, Underline, Undo2, type LucideIcon } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RichTextToolbarButton, useEditorRerender } from "@/components/ui/rich-text-toolbar";
import { cn } from "@/lib/cn";
import { BULLET_GLYPHS, BULLET_STYLE_LABELS, BULLET_STYLES, FILL_COLORS, NUMBER_STYLES, TEXT_COLORS, listMarker, type BlockAlign, type BulletStyle, type FillColor, type HeadingLevel, type NumberStyle, type TextColor } from "../rich-text";
import { changeIndent, currentAlign, setAlign, setHighlight, setTextColor, toggleList } from "./rich-doc-extensions";
import { ColorChoices, MenuChoice, ToolbarMenu } from "./rich-doc-menu";
import { TableToolbarMenu } from "./rich-doc-table";

const ICON = "size-3.5";

function ToolbarButton(props: Omit<React.ComponentProps<typeof RichTextToolbarButton>, "size">) {
  return <RichTextToolbarButton {...props} size="sm" />;
}

const Divider = () => <span className="mx-1 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />;

const STYLES: { level: HeadingLevel | 0; label: string; className: string }[] = [
  { level: 0, label: "Normal text", className: "" },
  { level: 1, label: "Large heading", className: "text-[17px] font-bold" },
  { level: 2, label: "Heading", className: "text-[15px] font-bold" },
  { level: 3, label: "Small heading", className: "font-bold" },
];

function StyleMenu({ editor }: { editor: Editor }) {
  const level = editor.isActive("heading") ? (editor.getAttributes("heading").level as HeadingLevel) : 0;
  return (
    <ToolbarMenu editor={editor} label="Text style" trigger={<span className="min-w-[5.5rem] px-0.5 text-left">{STYLES.find((style) => style.level === level)?.label}</span>}>
      {STYLES.map((style) => (
        <MenuChoice key={style.level} checked={style.level === level} onSelect={() => (style.level ? editor.chain().focus().setHeading({ level: style.level }).run() : editor.chain().focus().setParagraph().run())}>
          <span className={style.className}>{style.label}</span>
        </MenuChoice>
      ))}
    </ToolbarMenu>
  );
}

function ColorMenu({ editor }: { editor: Editor }) {
  const text = editor.isActive("accent") ? ((editor.getAttributes("accent").color as TextColor | null) ?? "red") : null;
  const highlight = editor.isActive("highlight") ? ((editor.getAttributes("highlight").color as FillColor | null) ?? "yellow") : null;
  return (
    <ToolbarMenu
      editor={editor}
      label="Colour"
      active={Boolean(text || highlight)}
      trigger={<span className="rich-text-swatches inline-flex rounded-[3px]" data-fill={highlight ?? undefined}><Baseline className={ICON} data-accent={text === "red" ? "" : (text ?? undefined)} /></span>}
    >
      <ColorChoices label="Text" kind="text" colors={TEXT_COLORS} current={text} onPick={(color) => setTextColor(editor, color)} />
      <ColorChoices label="Highlight" kind="fill" colors={FILL_COLORS} current={highlight} onPick={(color) => setHighlight(editor, color)} />
    </ToolbarMenu>
  );
}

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
    <ToolbarMenu editor={editor} label="Bullet style" narrow trigger={null}>
      {BULLET_STYLES.map((style) => (
        <DropdownMenuItem key={style} onSelect={() => applyBulletStyle(editor, style)} className={cn(inList && current === style && "font-semibold")}>
          <span aria-hidden="true" className="w-4 text-center">{BULLET_GLYPHS[style]}</span>
          {BULLET_STYLE_LABELS[style]}
        </DropdownMenuItem>
      ))}
    </ToolbarMenu>
  );
}

function NumberStyleMenu({ editor }: { editor: Editor }) {
  const current = (editor.getAttributes("orderedList").type as NumberStyle | null) ?? "1";
  const inList = editor.isActive("orderedList");
  const example = (type: NumberStyle) => [0, 1, 2].map((index) => listMarker({ type: "orderedList", attrs: { type }, content: [] }, index)).join("  ");
  return (
    <ToolbarMenu editor={editor} label="Number style" narrow trigger={null}>
      {NUMBER_STYLES.map((style) => (
        <DropdownMenuItem
          key={style}
          onSelect={() => {
            const chain = editor.chain().focus();
            if (!inList) chain.toggleOrderedList();
            chain.updateAttributes("orderedList", { type: style === "1" ? null : style }).run();
          }}
          className={cn("tabular-nums", inList && current === style && "font-semibold")}
        >
          {example(style)}
        </DropdownMenuItem>
      ))}
    </ToolbarMenu>
  );
}

const ALIGNS: { align: BlockAlign | "left"; label: string; icon: LucideIcon }[] = [
  { align: "left", label: "Align left", icon: AlignLeft },
  { align: "center", label: "Align centre", icon: AlignCenter },
  { align: "right", label: "Align right", icon: AlignRight },
  { align: "justify", label: "Justify", icon: AlignJustify },
];

function AlignMenu({ editor }: { editor: Editor }) {
  const current = currentAlign(editor);
  const Icon = ALIGNS.find((entry) => entry.align === current)!.icon;
  return (
    <ToolbarMenu editor={editor} label="Alignment" trigger={<Icon className={ICON} />}>
      {ALIGNS.map(({ align, label, icon: OptionIcon }) => (
        <MenuChoice key={align} checked={align === current} onSelect={() => setAlign(editor, align)}>
          <OptionIcon className="size-4" /> {label}
        </MenuChoice>
      ))}
    </ToolbarMenu>
  );
}

/** The formatting buttons above a formatted text (section text, terms). */
export function RichDocToolbar({ editor, label, onAddImages, className }: { editor: Editor; label: string; onAddImages?: () => void; className?: string }) {
  useEditorRerender(editor);
  const is = (name: string) => editor.isActive(name);
  const mark = (name: "bold" | "italic" | "underline" | "strike", title: string, icon: React.ReactNode) => (
    <ToolbarButton label={title} active={is(name)} onClick={() => editor.chain().focus().toggleMark(name).run()}>
      {icon}
    </ToolbarButton>
  );
  return (
    <div role="toolbar" aria-label={`${label} formatting`} className={cn("flex flex-wrap items-center gap-0.5 px-1 py-0.5", className)}>
      <StyleMenu editor={editor} />
      <Divider />
      {mark("bold", "Bold", <Bold className={ICON} />)}
      {mark("italic", "Italic", <Italic className={ICON} />)}
      {mark("underline", "Underline", <Underline className={ICON} />)}
      {mark("strike", "Strikethrough", <Strikethrough className={ICON} />)}
      <ColorMenu editor={editor} />
      <Divider />
      <ToolbarButton label="Bulleted list" active={is("bulletList")} onClick={() => toggleList(editor, "bulletList")}>
        <List className={ICON} />
      </ToolbarButton>
      <BulletStyleMenu editor={editor} />
      <ToolbarButton label="Numbered list" active={is("orderedList")} onClick={() => toggleList(editor, "orderedList")}>
        <ListOrdered className={ICON} />
      </ToolbarButton>
      <NumberStyleMenu editor={editor} />
      <ToolbarButton label="Decrease indent" onClick={() => changeIndent(editor, -1)}>
        <IndentDecrease className={ICON} />
      </ToolbarButton>
      <ToolbarButton label="Increase indent" onClick={() => changeIndent(editor, 1)}>
        <IndentIncrease className={ICON} />
      </ToolbarButton>
      <AlignMenu editor={editor} />
      <Divider />
      <TableToolbarMenu editor={editor} />
      {onAddImages ? (
        <ToolbarButton label="Add images" onClick={onAddImages}>
          <ImagePlus className={ICON} />
        </ToolbarButton>
      ) : null}
      <Divider />
      <ToolbarButton label="Clear formatting" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>
        <RemoveFormatting className={ICON} />
      </ToolbarButton>
      <span className="flex-1" />
      <ToolbarButton label="Undo" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
        <Undo2 className={ICON} />
      </ToolbarButton>
      <ToolbarButton label="Redo" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
        <Redo2 className={ICON} />
      </ToolbarButton>
    </div>
  );
}
