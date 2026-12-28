"use client";

import * as React from "react";
import type { Editor } from "@tiptap/react";
import { Baseline, Check, ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";

/** Gives the text its focus back when one of its menus closes. */
export function focusText(editor: Editor) {
  return (event: Event) => {
    event.preventDefault();
    if (!editor.isDestroyed) editor.commands.focus(undefined, { scrollIntoView: false });
  };
}

/** A toolbar button that opens a menu; the text keeps its selection, and gets the focus back when the menu closes. */
export function ToolbarMenu({ editor, label, active, trigger, narrow, className, children }: {
  editor: Editor;
  label: string;
  active?: boolean;
  trigger: React.ReactNode;
  /** Only the small arrow beside a button of its own. */
  narrow?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          className={cn(
            "inline-flex h-6 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[5px] text-[12px] text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-surface-muted data-[state=open]:text-foreground",
            narrow ? "w-4" : "px-1",
            active && "bg-accent text-accent-foreground",
          )}
        >
          {trigger}
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={cn("min-w-40", className)} onCloseAutoFocus={focusText(editor)}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A choice in a toolbar menu, ticked while it applies. */
export function MenuChoice({ checked, children, ...props }: React.ComponentProps<typeof DropdownMenuItem> & { checked: boolean }) {
  return (
    <DropdownMenuItem {...props} role="menuitemcheckbox" aria-checked={checked}>
      {children}
      <Check className={cn("ml-auto size-3.5 text-primary", !checked && "invisible")} aria-hidden="true" />
    </DropdownMenuItem>
  );
}

const colorName = (color: string) => color[0].toUpperCase() + color.slice(1);

/** A row of colours in a menu, the first one "none". */
export function ColorChoices<T extends string>({ label, colors, current, kind, onPick }: { label: string; colors: readonly T[]; current: T | null; kind: "text" | "fill"; onPick: (color: T | null) => void }) {
  return (
    <div role="group" aria-label={label} className="px-1 pb-1">
      <p className="px-1 py-1 text-xs font-medium text-muted-foreground">{label}</p>
      <div className="rich-text-swatches flex gap-0.5">
        {[null, ...colors].map((color) => (
          <DropdownMenuItem
            key={color ?? "none"}
            aria-label={color ? `${label}: ${color}` : `${label}: none`}
            title={color ? colorName(color) : "None"}
            onSelect={() => onPick(color)}
            className={cn("size-7 justify-center p-0", current === color && "bg-accent")}
          >
            {kind === "text" ? (
              <Baseline className="size-4" data-accent={color === "red" ? "" : (color ?? undefined)} />
            ) : (
              <span className={cn("size-4 rounded-[4px] border border-border-strong", !color && "bg-[linear-gradient(to_top_right,transparent_46%,var(--danger)_46%,var(--danger)_54%,transparent_54%)]")} data-fill={color ?? undefined} />
            )}
          </DropdownMenuItem>
        ))}
      </div>
    </div>
  );
}
