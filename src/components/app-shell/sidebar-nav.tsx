"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";
import type { ModuleKey } from "@/core/permissions/permissions";
import type { AccountFeatures } from "@/core/permissions/account-features";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isNavItemAllowed, settingsNav, type NavItem } from "./nav-items";
import { isCustomNavGroup, isNavPathVisible, type NavGroup } from "./nav-customization";
import { navItemClassName, navItemIconClassName } from "./nav-link-styles";

const COLLAPSED_GROUPS_STORAGE_KEY = "uaemanager.navGroupsCollapsed";

function readCollapsedGroups(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(COLLAPSED_GROUPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, boolean>;
    }
  } catch {
    // Ignore corrupt local storage entries.
  }
  return {};
}

function isNavItemActive(item: NavItem, businessId: string, pathname: string): boolean {
  const href = `/b/${businessId}${item.path}`;
  return pathname === href || (item.path !== "/overview" && pathname.startsWith(`${href}/`));
}

function NavLink({
  businessId,
  item,
  count = 0,
  collapsed,
  onNavigate,
}: {
  businessId: string;
  item: NavItem;
  /** Things to do there, shown beside the name. */
  count?: number;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname() ?? "";
  const href = `/b/${businessId}${item.path}`;
  const active = isNavItemActive(item, businessId, pathname);
  const Icon = item.icon;

  const linkNode = (
    <Link
      href={href}
      onClick={onNavigate}
      aria-label={collapsed ? item.label : undefined}
      className={navItemClassName({ active, collapsed })}
    >
      <Icon className={navItemIconClassName} />
      {!collapsed && <span className="truncate">{item.label}</span>}
      {!collapsed && count > 0 && <span className="ml-auto shrink-0 rounded-full bg-primary/10 px-1.5 text-[11px] font-semibold tabular-nums text-primary">{count}</span>}
    </Link>
  );

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{linkNode}</TooltipTrigger>
        <TooltipContent side="right">{item.label}{count > 0 ? ` (${count})` : ""}</TooltipContent>
      </Tooltip>
    );
  }

  return linkNode;
}

export function SidebarNav({
  businessId,
  modules,
  features,
  groups,
  hiddenNavPaths = [],
  counts,
  collapsed = false,
  onNavigate,
}: {
  businessId: string;
  modules: ModuleKey[];
  /** The account's features: items of a feature that is off are left out. */
  features?: AccountFeatures;
  /** The groups and items in the business's order (`resolveNavGroups`). */
  groups: readonly NavGroup[];
  hiddenNavPaths?: readonly string[];
  /** Things to do per path (e.g. e-invoices to send). */
  counts?: Readonly<Record<string, number>>;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname() ?? "";
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCollapsedGroups(readCollapsedGroups());
  }, []);

  const toggleGroup = useCallback((key: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage write failure.
      }
      return next;
    });
  }, []);

  return (
    <nav
      aria-label="Business modules"
      className={cn(
        "flex min-h-0 flex-1 flex-col pb-3",
        collapsed ? "px-1.5" : "px-2.5",
      )}
    >
      <div className={cn("overflow-y-auto py-3 no-scrollbar", collapsed ? "space-y-2" : "space-y-3")}>
        {groups.map((group) => {
          const items = group.items.filter((item) => isNavPathVisible(item.path, hiddenNavPaths) && isNavItemAllowed(item, modules, features));
          if (!items.length) return null;

          // Default groups are remembered by name (as before own groups existed), own groups by key so a rename keeps them.
          const collapseKey = isCustomNavGroup(group.key) ? group.key : group.label ?? group.key;
          const showGroupHeader = Boolean(group.label && !(items.length === 1 && group.label === items[0].label));
          const isGroupCollapsed = !collapsed && showGroupHeader && Boolean(collapsedGroups[collapseKey]);
          // A collapsed group still shows the page you are on.
          const shownItems = isGroupCollapsed ? items.filter((item) => isNavItemActive(item, businessId, pathname)) : items;

          return (
            <section key={group.key}>
              {showGroupHeader &&
                (collapsed ? (
                  <div className="my-1.5 border-t border-border/70" aria-hidden="true" />
                ) : (
                  <button
                    type="button"
                    onClick={() => toggleGroup(collapseKey)}
                    aria-expanded={!isGroupCollapsed}
                    className="group/heading mb-0.5 flex h-7 w-full items-center justify-between gap-2 rounded-[6px] pr-1 pl-2.5 text-left text-[10px] font-semibold tracking-[0.12em] text-muted-foreground/80 uppercase transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="truncate">{group.label}</span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground transition-colors group-hover/heading:bg-surface-muted group-hover/heading:text-foreground">
                          <ChevronDown className={cn("size-4 transition-transform duration-150", isGroupCollapsed && "-rotate-90")} aria-hidden />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="right">{isGroupCollapsed ? "Expand" : "Collapse"}</TooltipContent>
                    </Tooltip>
                  </button>
                ))}
              {shownItems.length > 0 && (
                <div className="space-y-0.5">
                  {shownItems.map((item) => (
                    <NavLink
                      key={item.path}
                      businessId={businessId}
                      item={item}
                      count={counts?.[item.path]}
                      collapsed={collapsed}
                      onNavigate={onNavigate}
                    />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {modules.includes("settings") && (
        <div className="mt-auto border-t border-border pt-2">
          <NavLink
            businessId={businessId}
            item={settingsNav}
            collapsed={collapsed}
            onNavigate={onNavigate}
          />
        </div>
      )}
    </nav>
  );
}
