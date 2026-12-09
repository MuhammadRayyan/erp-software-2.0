import { cn } from "@/lib/cn";

/**
 * Classes for a sidebar navigation link (business sidebar and platform admin
 * sidebar), so both navs look and behave the same.
 */
export function navItemClassName({ active = false, collapsed = false }: { active?: boolean; collapsed?: boolean } = {}) {
  return cn(
    "flex h-8.5 items-center rounded-[6px] text-[13px] text-muted-foreground outline-none transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
    collapsed ? "mx-auto size-9 justify-center px-0" : "gap-2.5 px-2.5",
    active && "bg-accent font-medium text-accent-foreground",
  );
}

/** Icon size used inside a navigation link. */
export const navItemIconClassName = "size-[16px] shrink-0";
