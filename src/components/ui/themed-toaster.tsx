"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { useTheme } from "next-themes";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import { Toaster, useSonner } from "sonner";

// Neutral app surface; the icon carries the status colour.
const toasterVars = {
  "--normal-bg": "var(--surface-raised)",
  "--normal-text": "var(--foreground)",
  "--normal-border": "var(--border-strong)",
  "--border-radius": "10px",
  "--width": "340px",
} as CSSProperties;

const EDGE = 20;

/**
 * How far messages stand from the bottom: above the buttons one needs next
 * (`data-toast-clear`: save bars, form footers, the footer of a side panel, the
 * bar for ticked rows) when those are in the same corner. Looked at while a
 * message is open, as a panel may open under it and pages scroll.
 */
function useClearOfButtons() {
  const open = useSonner().toasts.length > 0;
  const [bottom, setBottom] = useState(EDGE);
  useEffect(() => {
    if (!open) return;
    const look = () => {
      const corner = window.innerHeight - EDGE - 60;
      const tops = [...document.querySelectorAll("[data-toast-clear]")]
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.height > 0 && box.right > window.innerWidth - 380 && box.bottom > corner && box.top < window.innerHeight && box.top > window.innerHeight / 2)
        .map((box) => window.innerHeight - box.top + 8);
      setBottom(Math.round(Math.max(EDGE, ...tops)));
    };
    look();
    const timer = window.setInterval(look, 150);
    return () => window.clearInterval(timer);
  }, [open]);
  return bottom;
}

export function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  const bottom = useClearOfButtons();
  return (
    <Toaster
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      // Bottom-right, the owner's choice. Toasts there can sit over the row "⋯"
      // menus at the right edge of lists, so they are narrow, have a close
      // button and success toasts leave after 4 s (lifetimes in src/lib/toast.ts).
      position="bottom-right"
      offset={{ bottom, right: EDGE }}
      mobileOffset={{ bottom, right: 16, left: 16 }}
      // A readable list instead of the collapsed card deck that hides older toasts.
      expand
      visibleToasts={4}
      gap={8}
      closeButton
      style={toasterVars}
      icons={{
        success: <CircleCheck className="size-[18px] text-success" aria-hidden="true" />,
        error: <CircleAlert className="size-[18px] text-danger" aria-hidden="true" />,
        warning: <TriangleAlert className="size-[18px] text-warning" aria-hidden="true" />,
        info: <Info className="size-[18px] text-info" aria-hidden="true" />,
        loading: <LoaderCircle className="size-[18px] animate-spin text-muted-foreground" aria-hidden="true" />,
      }}
      toastOptions={{ className: "erp-toast" }}
    />
  );
}
