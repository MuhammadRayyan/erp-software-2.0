"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import { cn } from "@/lib/cn";

/** A formatting button for a Tiptap toolbar; keeps the editor's selection when clicked. */
export function RichTextToolbarButton({
  label,
  active,
  onClick,
  disabled,
  size = "default",
  children,
}: {
  label: string;
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
  size?: "default" | "sm";
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex items-center justify-center rounded-[5px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
        size === "sm" ? "size-6" : "size-7",
        active && "bg-accent text-accent-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Re-renders on every editor transaction so a toolbar shows the current formatting. */
export function useEditorRerender(editor: Editor | null) {
  const [, forceRender] = React.useReducer((count: number) => count + 1, 0);
  React.useEffect(() => {
    if (!editor) return;
    editor.on("transaction", forceRender);
    return () => {
      editor.off("transaction", forceRender);
    };
  }, [editor]);
}
