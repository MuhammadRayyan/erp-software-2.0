"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Baseline, Bold, IndentDecrease, IndentIncrease, Italic, List, ListOrdered, RemoveFormatting, Underline, type LucideIcon } from "lucide-react";
import { RichTextToolbarButton } from "@/components/ui/rich-text-toolbar";
import { cn } from "@/lib/cn";

/** What a line item's description can have, in the order of its buttons. */
const LINE_TOOLS = {
  bold: { label: "Bold", icon: Bold },
  italic: { label: "Italic", icon: Italic },
  underline: { label: "Underline", icon: Underline },
  red: { label: "Red text", icon: Baseline },
  bullets: { label: "Bulleted list", icon: List },
  numbers: { label: "Numbered list", icon: ListOrdered },
  outdent: { label: "Decrease indent", icon: IndentDecrease },
  indent: { label: "Increase indent", icon: IndentIncrease },
  clear: { label: "Clear formatting", icon: RemoveFormatting },
} satisfies Record<string, { label: string; icon: LucideIcon }>;
export type LineTool = keyof typeof LINE_TOOLS;

type LineToolbarProps = {
  /** The tools that apply where the caret is. */
  on?: Partial<Record<LineTool, boolean>>;
  onTool?: (tool: LineTool) => void;
};

function LineToolbar({ on = {}, onTool }: LineToolbarProps) {
  return (
    <div role="toolbar" aria-label="Description formatting" className="flex items-center gap-0.5">
      {(Object.keys(LINE_TOOLS) as LineTool[]).map((tool) => {
        const { label, icon: Icon } = LINE_TOOLS[tool];
        return (
          <React.Fragment key={tool}>
            {tool === "bullets" || tool === "clear" ? <span className="mx-1 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" /> : null}
            <RichTextToolbarButton label={label} size="sm" active={on[tool]} disabled={!onTool} onClick={() => onTool?.(tool)}>
              <Icon className={cn("size-3.5", tool === "red" && "text-danger")} />
            </RichTextToolbarButton>
          </React.Fragment>
        );
      })}
    </div>
  );
}

const Place = React.createContext<{ host: HTMLElement | null; setHost: (host: HTMLElement | null) => void }>({ host: null, setHost: () => {} });

/**
 * The buttons that format line descriptions stand in one place, the header of
 * the lines, and work on the description being edited: beside it they would
 * cover the next line. Wrap the form in this, put `LineToolsPlace` in the
 * header; a description being edited renders `LineTools`.
 */
export function LineToolsProvider({ children }: { children: React.ReactNode }) {
  const [host, setHost] = React.useState<HTMLElement | null>(null);
  const place = React.useMemo(() => ({ host, setHost }), [host]);
  return <Place.Provider value={place}>{children}</Place.Provider>;
}

/** Where the buttons stand; off while no description is being edited. */
export function LineToolsPlace() {
  const { setHost } = React.useContext(Place);
  return (
    <div>
      <div ref={setHost} className="peer" />
      <div className="peer-[:not(:empty)]:hidden">
        <LineToolbar />
      </div>
    </div>
  );
}

/** The buttons for the description being edited. */
export function LineTools(props: LineToolbarProps) {
  const { host } = React.useContext(Place);
  return host ? createPortal(<LineToolbar {...props} />, host) : null;
}
