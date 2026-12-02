"use client";

import * as React from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  ImageIcon,
  Upload,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  RemoveFormatting,
  Underline,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { IMAGE_ACCEPT, formatKb, prepareImageUpload } from "@/lib/image-upload";

/** Lets the user upload images (embedded in the content) within these limits. */
export interface RichTextImageUpload {
  maxImages: number;
  maxDimension: number;
  maxBytes: number;
}

function countEmbeddedImages(editor: Editor): number {
  let count = 0;
  editor.state.doc.descendants((node) => {
    if (node.type.name === "image" && String(node.attrs.src ?? "").startsWith("data:")) count += 1;
  });
  return count;
}

/**
 * A small rich-text editor for emails and signatures: bold, italic, underline,
 * lists, quotes, links and images by web address. Produces plain HTML that the
 * server cleans again before it is stored or sent.
 */
export interface RichTextEditorProps {
  /** Initial HTML. Later changes to this prop are ignored; remount (key) to reset. */
  defaultValue: string;
  onChange: (html: string) => void;
  placeholder?: string;
  /** Accessible name for the editing area. */
  ariaLabel: string;
  id?: string;
  invalid?: boolean;
  /** Offered in the image menu, e.g. the company logo from the business profile. */
  suggestedImage?: { label: string; src: string } | null;
  /** Allow uploading images from the computer (otherwise images are web addresses only). */
  imageUpload?: RichTextImageUpload | null;
  minHeightClass?: string;
  className?: string;
  disabled?: boolean;
}

function ToolbarButton({
  label,
  active,
  onClick,
  disabled,
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      // Keep the editor's selection when the toolbar is clicked.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex size-7 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
        active && "bg-accent text-accent-foreground",
      )}
    >
      {children}
    </button>
  );
}

function normaliseUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return trimmed;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return `mailto:${trimmed}`;
  return `https://${trimmed}`;
}

function LinkMenu({ editor }: { editor: Editor }) {
  const [open, setOpen] = React.useState(false);
  const [url, setUrl] = React.useState("");
  const active = editor.isActive("link");

  const apply = () => {
    const href = normaliseUrl(url);
    const chain = editor.chain().focus().extendMarkRange("link");
    if (href) chain.setLink({ href }).run();
    else chain.unsetLink().run();
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setUrl((editor.getAttributes("link").href as string | undefined) ?? "");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Link"
          title="Link"
          aria-pressed={active}
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            "inline-flex size-7 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            active && "bg-accent text-accent-foreground",
          )}
        >
          <Link2 className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-3">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <label htmlFor="rte-link-url" className="text-xs font-medium text-foreground">
            Web address or email
          </label>
          <Input id="rte-link-url" autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
          <div className="flex justify-end gap-2">
            {active ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setOpen(false);
                }}
              >
                Remove link
              </Button>
            ) : null}
            <Button press={false} type="submit" size="sm">
              Apply
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** New images start at most this wide; drag a corner to change it. */
const DEFAULT_IMAGE_WIDTH = 180;

function naturalSize(src: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const image = new window.Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

async function insertSized(editor: Editor, src: string) {
  const size = await naturalSize(src);
  if (!size || !size.width) {
    editor.chain().focus().setImage({ src, width: DEFAULT_IMAGE_WIDTH }).run();
    return;
  }
  const width = Math.min(DEFAULT_IMAGE_WIDTH, size.width);
  const height = Math.round((size.height / size.width) * width);
  editor.chain().focus().setImage({ src, width, height }).run();
}

function ImageMenu({
  editor,
  suggested,
  upload,
}: {
  editor: Editor;
  suggested?: { label: string; src: string } | null;
  upload?: RichTextImageUpload | null;
}) {
  const [open, setOpen] = React.useState(false);
  const [url, setUrl] = React.useState("");
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const embeddedCount = open ? countEmbeddedImages(editor) : 0;
  const uploadFull = Boolean(upload && embeddedCount >= upload.maxImages);

  const insert = (src: string) => {
    const isEmbedded = src.startsWith("data:image/");
    if (!isEmbedded && !/^https?:\/\//i.test(src.trim())) {
      setError("Use a web address starting with https://");
      return;
    }
    if (isEmbedded && upload && countEmbeddedImages(editor) >= upload.maxImages) {
      setError(`You can add up to ${upload.maxImages} uploaded images.`);
      return;
    }
    void insertSized(editor, src.trim());
    setOpen(false);
    setUrl("");
    setError("");
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Image"
          title="Image"
          onMouseDown={(event) => event.preventDefault()}
          className="inline-flex size-7 items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ImageIcon className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-3 p-3">
        {suggested ? (
          <Button type="button" variant="secondary" size="sm" className="w-full" onClick={() => insert(suggested.src)}>
            {suggested.label}
          </Button>
        ) : null}
        {upload ? (
          <div className="space-y-1.5">
            <input
              ref={fileInput}
              type="file"
              accept={IMAGE_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                setBusy(true);
                const result = await prepareImageUpload(file, upload);
                setBusy(false);
                if (!result.ok) setError(result.error);
                else insert(result.dataUrl);
              }}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="w-full"
              disabled={busy || uploadFull}
              onClick={() => fileInput.current?.click()}
            >
              <Upload className="size-3.5" />
              {busy ? "Preparing image…" : "Upload from computer"}
            </Button>
            <p className="text-xs text-muted-foreground">
              {uploadFull
                ? `You've added the maximum of ${upload.maxImages} uploaded images.`
                : `PNG, JPG, GIF or WebP, up to ${formatKb(upload.maxBytes)}. Up to ${upload.maxImages} images; large ones are shrunk.`}
            </p>
          </div>
        ) : null}
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            insert(url);
          }}
        >
          <label htmlFor="rte-image-url" className="text-xs font-medium text-foreground">
            Image web address
          </label>
          <Input
            id="rte-image-url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError("");
            }}
            placeholder="https://…/logo.png"
          />
          {error ? <p className="text-xs text-danger">{error}</p> : null}
          <div className="flex justify-end">
            <Button press={false} type="submit" size="sm">
              Insert
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export function RichTextEditor({
  defaultValue,
  onChange,
  placeholder,
  ariaLabel,
  id,
  invalid,
  suggestedImage,
  imageUpload,
  minHeightClass = "min-h-48",
  className,
  disabled,
}: RichTextEditorProps) {
  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
        strike: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https" },
      }),
      // Embedded (data:) images come from uploads or the company logo; the server limits their number and size.
      // Drag a corner to resize; the width/height are saved with the content (so a
      // signature image keeps its size in every email).
      Image.configure({
        inline: false,
        allowBase64: true,
        resize: {
          enabled: !disabled,
          directions: ["top-left", "top-right", "bottom-left", "bottom-right"],
          minWidth: 32,
          minHeight: 16,
          alwaysPreserveAspectRatio: true,
        },
      }),
      Placeholder.configure({ placeholder: placeholder ?? "" }),
    ],
    content: defaultValue,
    editorProps: {
      attributes: {
        id: id ?? "",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": ariaLabel,
        ...(invalid ? { "aria-invalid": "true" } : {}),
        class: cn("rich-text-content px-3.5 py-3 text-sm leading-6 text-foreground outline-none", minHeightClass),
      },
    },
    onUpdate: ({ editor: current }) => onChangeRef.current(current.isEmpty ? "" : current.getHTML()),
  });

  // Re-render on every editor transaction so the toolbar shows the current formatting.
  const [, forceRender] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(() => {
    if (!editor) return;
    editor.on("transaction", forceRender);
    return () => {
      editor.off("transaction", forceRender);
    };
  }, [editor]);

  const ready = Boolean(editor && !editor.isDestroyed);
  const is = (name: string) => (ready && editor ? editor.isActive(name) : false);
  const state = {
    bold: is("bold"),
    italic: is("italic"),
    underline: is("underline"),
    bulletList: is("bulletList"),
    orderedList: is("orderedList"),
    blockquote: is("blockquote"),
    canUndo: ready && editor ? editor.can().undo() : false,
    canRedo: ready && editor ? editor.can().redo() : false,
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border bg-surface-raised transition-colors focus-within:ring-2 focus-within:ring-ring",
        invalid ? "border-danger" : "border-border-strong",
        className,
      )}
    >
      <div role="toolbar" aria-label={`${ariaLabel} formatting`} className="flex flex-wrap items-center gap-0.5 border-b border-border bg-surface px-1.5 py-1">
        {editor && ready ? (
          <>
            <ToolbarButton label="Bold" active={state.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
              <Bold className="size-4" />
            </ToolbarButton>
            <ToolbarButton label="Italic" active={state.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
              <Italic className="size-4" />
            </ToolbarButton>
            <ToolbarButton label="Underline" active={state.underline} onClick={() => editor.chain().focus().toggleUnderline().run()}>
              <Underline className="size-4" />
            </ToolbarButton>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
            <ToolbarButton label="Bulleted list" active={state.bulletList} onClick={() => editor.chain().focus().toggleBulletList().run()}>
              <List className="size-4" />
            </ToolbarButton>
            <ToolbarButton label="Numbered list" active={state.orderedList} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
              <ListOrdered className="size-4" />
            </ToolbarButton>
            <ToolbarButton label="Quote" active={state.blockquote} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
              <Quote className="size-4" />
            </ToolbarButton>
            <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
            <LinkMenu editor={editor} />
            <ImageMenu editor={editor} suggested={suggestedImage} upload={imageUpload} />
            <ToolbarButton label="Clear formatting" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}>
              <RemoveFormatting className="size-4" />
            </ToolbarButton>
            <span className="ml-auto" />
            <ToolbarButton label="Undo" disabled={!state.canUndo} onClick={() => editor.chain().focus().undo().run()}>
              <Undo2 className="size-4" />
            </ToolbarButton>
            <ToolbarButton label="Redo" disabled={!state.canRedo} onClick={() => editor.chain().focus().redo().run()}>
              <Redo2 className="size-4" />
            </ToolbarButton>
          </>
        ) : (
          <span className="h-7" />
        )}
      </div>
      {editor ? (
        <EditorContent editor={editor} />
      ) : (
        <div className={cn("px-3.5 py-3 text-sm text-muted-foreground", minHeightClass)}>Loading editor…</div>
      )}
    </div>
  );
}
