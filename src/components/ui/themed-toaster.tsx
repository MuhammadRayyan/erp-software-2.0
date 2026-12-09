"use client";

import type { CSSProperties } from "react";
import { useTheme } from "next-themes";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import { Toaster } from "sonner";

// Neutral app surface; the icon and a thin left accent carry the status colour.
const toasterVars = {
  "--normal-bg": "var(--surface-raised)",
  "--normal-text": "var(--foreground)",
  "--normal-border": "var(--border-strong)",
  "--border-radius": "10px",
  "--width": "380px",
} as CSSProperties;

export function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      // Top centre, below the 56px header (72px keeps the close button off the header too): the empty middle of the page heading. Bottom-right
      // covered the row "⋯" menus (and bottom-centre would cover list rows); this also stays clear
      // of the sticky Save bar and the bulk-action bar at the bottom.
      position="top-center"
      offset={{ top: 72 }}
      mobileOffset={{ top: 72, right: 16, left: 16 }}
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
