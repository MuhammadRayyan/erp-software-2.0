"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  ArrowRightLeft,
  Banknote,
  CircleHelp,
  ContactRound,
  FileInput,
  FileMinus2,
  FilePlus2,
  FileText,
  FolderKanban,
  HandCoins,
  Menu,
  Package,
  PackageCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  ReceiptText,
  Scale,
  Search,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Truck,
} from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { CommandPalette, type CommandItem } from "@/components/command-palette";
import type { SearchResult } from "@/modules/search/search-service";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { ModuleCapabilities, ModuleKey } from "@/core/permissions/permissions";
import type { AccountFeatures } from "@/core/permissions/account-features";
import { hasPermission } from "@/core/permissions/module-access";
import { requestGuardedNavigation } from "@/hooks/use-unsaved-changes";
import { AccountMenu } from "@/components/account-menu";
import { getFlatSettingsItems } from "@/modules/settings/settings-registry";
import { isNavItemAllowed, settingsNav } from "./nav-items";
import { isNavPathVisible, resolveDefaultLandingPath, resolveNavGroups, type NavGroup, type NavLayoutGroup } from "./nav-customization";
import { SidebarNav } from "./sidebar-nav";
import { NotificationBell } from "./notification-bell";
import { OPEN_SETUP_CHECKLIST_EVENT, SetupChecklistButton } from "./setup-checklist-button";
import { cn } from "@/lib/cn";
import { initials } from "@/lib/initials";
import { showSetupChecklistAction } from "@/modules/onboarding/actions";

const SIDEBAR_STORAGE_KEY = "uaemanager.sidebarCollapsed";
const SIDEBAR_COOKIE_NAME = "ui-sidebar-collapsed";

type BusinessOption = { id: string; name: string };

type ShellProps = {
  children: React.ReactNode;
  business: BusinessOption;
  initialSidebarCollapsed?: boolean;
  modules: ModuleKey[];
  /** The account's features (account-features.ts): menu items and settings of a feature that is off are left out. */
  features?: AccountFeatures;
  capabilities?: ModuleCapabilities;
  hiddenNavPaths?: readonly string[];
  /** The business's own menu order and groups; null for the default setup. */
  navLayout?: readonly NavLayoutGroup[] | null;
  user: {
    name: string;
    email: string;
    isSuperAdmin?: boolean;
    isAdministrator?: boolean;
    requiresApproval?: boolean;
  };
  unreadNotificationsCount?: number;
  pendingApprovalsCount?: number;
  /** Things to do per sidebar path. */
  navCounts?: Readonly<Record<string, number>>;
};

function buildCommands(
  business: BusinessOption,
  modules: ModuleKey[],
  features: AccountFeatures | undefined,
  capabilities: ModuleCapabilities | undefined,
  navGroups: readonly NavGroup[],
  hiddenNavPaths: readonly string[],
  isSuperAdmin: boolean,
  isAdministrator: boolean,
  requiresApproval: boolean,
  push: (path: string) => void,
): CommandItem[] {
  const go = (path: string) => () => push(`/b/${business.id}${path}`);
  const navigation: CommandItem[] = [];
  for (const group of navGroups) {
    for (const item of group.items) {
      if (!isNavPathVisible(item.path, hiddenNavPaths) || !isNavItemAllowed(item, modules, features)) continue;
      const extraKeywords =
        item.path === "/tax/vat"
          ? "vat tax fta form 201 accounting reports return"
          : item.path === "/inventory/adjustments"
            ? "stock adjustment count writeoff opening balance"
            : item.path === "/accounting/fx-revaluation"
              ? "foreign exchange currency unrealized gain loss revalue period end closing rate"
              : "";
      navigation.push({
        group: "Navigation",
        label: item.label,
        hint: group.label ?? "Overview",
        icon: item.icon,
        keywords: [group.label, item.label, item.path, extraKeywords].filter(Boolean).join(" "),
        onSelect: go(item.path),
      });
    }
  }

  const hasSettingsModule = modules.includes("settings");
  const settings: CommandItem[] = [];
  if (hasSettingsModule) {
    settings.push({
      group: "Settings",
      label: settingsNav.label,
      hint: "Hub",
      icon: settingsNav.icon,
      keywords: "settings preferences configuration hub",
      onSelect: go(settingsNav.path),
    });
  }
  for (const item of getFlatSettingsItems({
    businessId: business.id,
    isAdmin: isAdministrator,
    isSuperAdmin,
    canBackUp: Boolean(capabilities && hasPermission(capabilities, "settings", "backup")),
    hasSettingsModule,
    features,
  })) {
    settings.push({
      group: "Settings",
      label: item.pageTitle ? `${item.pageTitle} › ${item.title}` : item.title,
      hint: item.groupShortLabel,
      icon: item.icon,
      keywords: item.keywords,
      onSelect: () => push(item.href),
    });
  }
  if (isSuperAdmin) {
    settings.push({
      group: "Settings",
      label: "Platform admin console",
      hint: "Super admin",
      icon: Activity,
      keywords: "admin tenants engine health",
      onSelect: () => push("/admin"),
    });
  }

  const canCreate = (mod: ModuleKey) =>
    modules.includes(mod) && (capabilities ? hasPermission(capabilities, mod, "create") : true);
  const canPost = (mod: ModuleKey) =>
    modules.includes(mod) && (capabilities ? hasPermission(capabilities, mod, "post") : true);

  const actions: CommandItem[] = [];
  if (canCreate("sales")) {
    if (isNavPathVisible("/sales/invoices", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New invoice", hint: "Create", icon: ReceiptText, keywords: "new create add sales invoice", onSelect: go("/sales/invoices/new") });
    }
    if (isNavPathVisible("/sales/receipts", hiddenNavPaths) && (requiresApproval || canPost("sales"))) {
      actions.push({ group: "Create", label: "Record receipt", hint: "Create", icon: Receipt, keywords: "new create add record customer receipt payment collection", onSelect: go("/sales/receipts/new") });
    }
    if (isNavPathVisible("/sales/quotes", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New sales quote", hint: "Create", icon: ReceiptText, keywords: "new create add quote quotation sales", onSelect: go("/sales/quotes/new") });
    }
    if (isNavPathVisible("/sales/orders", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New sales order", hint: "Create", icon: ShoppingCart, keywords: "new create add sales order", onSelect: go("/sales/orders/new") });
    }
    if (isNavPathVisible("/sales/proformas", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New pro forma invoice", hint: "Create", icon: ReceiptText, keywords: "new create add pro forma proforma invoice advance", onSelect: go("/sales/proformas/new") });
    }
    if (isNavPathVisible("/sales/credit-notes", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New credit note", hint: "Create", icon: FileMinus2, keywords: "new create add sales credit note refund", onSelect: go("/sales/credit-notes/new") });
    }
    if (isNavPathVisible("/customers", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New customer", hint: "Create", icon: ContactRound, keywords: "new create add customer sales", onSelect: go("/customers/new") });
    }
  }
  if (canCreate("purchases")) {
    if (isNavPathVisible("/purchases/invoices", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New purchase invoice", hint: "Create", icon: FileInput, keywords: "new create add purchase invoice bill purchases", onSelect: go("/purchases/invoices/new") });
    }
    if (isNavPathVisible("/purchases/payments", hiddenNavPaths) && (requiresApproval || canPost("purchases"))) {
      actions.push({ group: "Create", label: "Record payment", hint: "Create", icon: HandCoins, keywords: "new create add record supplier vendor payment disbursement", onSelect: go("/purchases/payments/new") });
    }
    if (isNavPathVisible("/purchases/quotes", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New purchase quote", hint: "Create", icon: FileText, keywords: "new create add purchase quote rfq", onSelect: go("/purchases/quotes/new") });
    }
    if (isNavPathVisible("/purchases/orders", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New purchase order", hint: "Create", icon: ShoppingCart, keywords: "new create add purchase order", onSelect: go("/purchases/orders/new") });
    }
    if (isNavPathVisible("/purchases/proformas", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New supplier pro forma", hint: "Create", icon: FileText, keywords: "new create add supplier pro forma proforma advance", onSelect: go("/purchases/proformas/new") });
    }
    if (isNavPathVisible("/purchases/debit-notes", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New debit note", hint: "Create", icon: FilePlus2, keywords: "new create add purchase debit note supplier refund", onSelect: go("/purchases/debit-notes/new") });
    }
    if (isNavPathVisible("/suppliers", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New supplier", hint: "Create", icon: Truck, keywords: "new create add supplier vendor purchases", onSelect: go("/suppliers/new") });
    }
  }
  if ((canCreate("sales") || canCreate("inventory")) && isNavPathVisible("/sales/delivery-notes", hiddenNavPaths)) {
    actions.push({ group: "Create", label: "New delivery note", hint: "Create", icon: Truck, keywords: "new create add delivery note dispatch fulfillment", onSelect: go("/sales/delivery-notes/new") });
  }
  if ((canCreate("purchases") || canCreate("inventory")) && isNavPathVisible("/purchases/goods-receipts", hiddenNavPaths)) {
    actions.push({ group: "Create", label: "New goods receipt", hint: "Create", icon: PackageCheck, keywords: "new create add goods receipt grn receiving", onSelect: go("/purchases/goods-receipts/new") });
  }
  if (canCreate("inventory")) {
    if (isNavPathVisible("/inventory/items", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New inventory item", hint: "Create", icon: Package, keywords: "new create add item product sku inventory", onSelect: go("/inventory/items/new") });
    }
    if (isNavPathVisible("/inventory/adjustments", hiddenNavPaths)) {
      actions.push({ group: "Create", label: "New stock adjustment", hint: "Create", icon: SlidersHorizontal, keywords: "new create add stock adjustment inventory writeoff", onSelect: go("/inventory/adjustments/new") });
    }
  }
  if (canCreate("banking") && isNavPathVisible("/banking/accounts", hiddenNavPaths)) {
    actions.push(
      { group: "Create", label: "New bank account", hint: "Create", icon: Banknote, keywords: "new create add bank account", onSelect: go("/banking/accounts/new?type=bank") },
      { group: "Create", label: "New cash account", hint: "Create", icon: Banknote, keywords: "new create add cash account petty", onSelect: go("/banking/accounts/new?type=cash") },
      { group: "Create", label: "New bank transaction", hint: "Create", icon: Banknote, keywords: "new create add bank transaction money in out", onSelect: go("/banking/transactions/new") },
    );
    if (canPost("banking")) {
      actions.push({ group: "Create", label: "New transfer", hint: "Create", icon: ArrowRightLeft, keywords: "new create add bank transfer inter account", onSelect: go("/banking/transfers/new") });
    }
  }
  if (canCreate("accounting") && isNavPathVisible("/accounting/journal", hiddenNavPaths)) {
    actions.push({ group: "Create", label: "New journal entry", hint: "Create", icon: Scale, keywords: "new create add manual journal entry voucher debit credit", onSelect: go("/accounting/journal/new") });
  }
  if (canCreate("projects") && isNavPathVisible("/projects", hiddenNavPaths)) {
    actions.push({ group: "Create", label: "New project", hint: "Create", icon: FolderKanban, keywords: "new create add project", onSelect: go("/projects/new") });
  }
  if (canCreate("payroll") && isNavPathVisible("/payroll/payslips", hiddenNavPaths)) {
    actions.push({ group: "Create", label: "New payslip", hint: "Create", icon: ReceiptText, keywords: "new create add payroll payslip salary", onSelect: go("/payroll/payslips/new") });
  }

  return [...actions, ...navigation, ...settings];
}

function ActiveBusinessLabel({
  business,
  collapsed = false,
}: {
  business: BusinessOption;
  collapsed?: boolean;
}) {

  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            aria-label={business.name}
            className="mx-auto flex size-9 items-center justify-center rounded-[7px] border border-border/80 bg-surface-raised text-xs font-bold text-primary"
          >
            {initials(business.name, 1)}
          </div>
        </TooltipTrigger>
        <TooltipContent side="right">{business.name}</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <div className="px-2 py-1" aria-label={`Active business: ${business.name}`}>
      <p className="truncate text-xs font-semibold text-foreground">{business.name}</p>
    </div>
  );
}

export function AppShell({
  children,
  business,
  initialSidebarCollapsed = false,
  modules,
  features,
  capabilities,
  hiddenNavPaths = [],
  navLayout = null,
  user,
  unreadNotificationsCount = 0,
  pendingApprovalsCount = 0,
  navCounts,
}: ShellProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialSidebarCollapsed);
  const [shortcutLabel, setShortcutLabel] = useState("Ctrl K");
  const isSuperAdmin = Boolean(user.isSuperAdmin);
  const isAdministrator = user.isAdministrator ?? false;
  const requiresApproval = Boolean(user.requiresApproval);
  const defaultLandingPath = useMemo(
    () => resolveDefaultLandingPath(hiddenNavPaths, new Set(modules), features),
    [hiddenNavPaths, modules, features],
  );

  const navGroups = useMemo(() => resolveNavGroups(navLayout), [navLayout]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const searchRecords = useCallback(async (text: string, signal: AbortSignal): Promise<CommandItem[]> => {
    const response = await fetch(`/api/businesses/${business.id}/search?q=${encodeURIComponent(text)}`, { signal });
    if (!response.ok) throw new Error("Search failed.");
    const { results } = (await response.json()) as { results: SearchResult[] };
    return results.map((result) => ({
      id: result.id,
      group: "Found",
      label: result.detail ? `${result.label} · ${result.detail}` : result.label,
      hint: result.kind,
      onSelect: () => { const path = `/b/${business.id}${result.path}`; requestGuardedNavigation(path, () => router.push(path)); },
    }));
  }, [business.id, router]);

  const commands = useMemo(
    () =>
      buildCommands(
        business,
        modules,
        features,
        capabilities,
        navGroups,
        hiddenNavPaths,
        isSuperAdmin,
        isAdministrator,
        requiresApproval,
        (path) => requestGuardedNavigation(path, () => router.push(path)),
      ),
    [business, modules, features, capabilities, navGroups, hiddenNavPaths, isSuperAdmin, isAdministrator, requiresApproval, router],
  );

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (stored === "1" || stored === "0") {
        const next = stored === "1";
        setSidebarCollapsed(next);
        document.cookie = `${SIDEBAR_COOKIE_NAME}=${stored}; path=/; max-age=31536000; SameSite=Lax`;
      }
    } catch {
      // Ignore storage access failure.
    }
    if (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
      setShortcutLabel("⌘K");
    }
  }, []);

  function toggleSidebarCollapsed() {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      const serialized = next ? "1" : "0";
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, serialized);
        document.cookie = `${SIDEBAR_COOKIE_NAME}=${serialized}; path=/; max-age=31536000; SameSite=Lax`;
      } catch {
        // Ignore storage write failure.
      }
      return next;
    });
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <TooltipProvider>
      <div className="min-h-dvh bg-background">
        <header className="sticky top-0 z-40 flex h-14 items-center border-b border-border bg-surface/95 px-3 backdrop-blur-sm lg:pl-4">
          <div className="flex w-full items-center gap-2">
            <DialogRoot open={mobileOpen} onOpenChange={setMobileOpen}>
              <DialogTrigger asChild>
                <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation">
                  <Menu className="size-5" />
                </Button>
              </DialogTrigger>
              <DialogContent className="nav-surface top-0 left-0 h-dvh w-[290px] max-w-[86vw] translate-x-0 translate-y-0 rounded-none border-y-0 border-l-0 p-0">
                <DialogTitle className="sr-only">Navigation</DialogTitle>
                <div className="flex h-full flex-col pt-4">
                  <div className="px-4 pb-3"><BrandMark /></div>
                  <div className="border-y border-border px-3 py-2">
                    <ActiveBusinessLabel business={business} />
                  </div>
                  <SidebarNav
                    businessId={business.id}
                    modules={modules}
                    features={features}
                    groups={navGroups}
                    hiddenNavPaths={hiddenNavPaths}
                    counts={navCounts}
                    onNavigate={() => setMobileOpen(false)}
                  />
                </div>
              </DialogContent>
            </DialogRoot>

            <Link href={`/b/${business.id}${defaultLandingPath}`} className="hidden w-[222px] shrink-0 lg:block">
              <BrandMark />
            </Link>
            <div className="min-w-0 flex-1 lg:hidden">
              <p className="truncate text-sm font-semibold">{business.name}</p>
            </div>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Search or jump to (Ctrl K)"
              aria-keyshortcuts="Control+K"
              className="mx-auto hidden h-8 w-full max-w-sm items-center gap-2 rounded-md border border-border bg-surface-raised px-3 text-left text-[13px] text-muted-foreground transition-colors hover:border-border-strong hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex"
            >
              <Search className="size-3.5" /> Search or jump to… <kbd className="ml-auto text-[11px]">{shortcutLabel}</kbd>
            </button>

            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-label="Search or jump to (Ctrl K)"
              onClick={() => setPaletteOpen(true)}
            >
              <Search className="size-[18px]" />
            </Button>

            {pendingApprovalsCount > 0 && (
              <Button asChild variant="ghost" size="sm" className="inline-flex h-8 gap-1 px-2 text-xs">
                <Link
                  href={`/b/${business.id}/approvals`}
                  title="Waiting for approval"
                  aria-label={`${pendingApprovalsCount} pending approvals`}
                >
                  <ShieldCheck className="size-4 text-warning" />
                  <span className="font-semibold tabular-nums">{pendingApprovalsCount}</span>
                </Link>
              </Button>
            )}
            {isAdministrator ? <SetupChecklistButton businessId={business.id} /> : null}
            <NotificationBell
              businessId={business.id}
              initialUnreadCount={unreadNotificationsCount}
            />
            <Button variant="ghost" size="icon" aria-label="Help" title="Help" onClick={() => setHelpOpen(true)}>
              <CircleHelp className="size-[18px]" />
            </Button>
            <AccountMenu user={user} businessId={business.id} />
          </div>
        </header>

        <div className="flex min-h-[calc(100dvh-3.5rem)]">
          <aside
            data-sidebar-collapsed={sidebarCollapsed ? "true" : "false"}
            className={cn(
              "nav-surface sticky top-14 hidden h-[calc(100dvh-3.5rem)] shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-150 ease-out lg:flex",
              sidebarCollapsed ? "w-16" : "w-60",
            )}
          >
            <div className={cn("border-b border-border py-2", sidebarCollapsed ? "px-2" : "px-2.5")}>
              <ActiveBusinessLabel business={business} collapsed={sidebarCollapsed} />
            </div>

            <SidebarNav
              businessId={business.id}
              modules={modules}
              features={features}
              groups={navGroups}
              hiddenNavPaths={hiddenNavPaths}
              counts={navCounts}
              collapsed={sidebarCollapsed}
            />

            <div className={cn("border-t border-border py-1.5", sidebarCollapsed ? "px-1.5" : "px-2.5")}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={toggleSidebarCollapsed}
                    aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                    aria-pressed={sidebarCollapsed}
                    className={cn(
                      "flex h-9 w-full items-center rounded-[6px] text-xs font-medium text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      sidebarCollapsed ? "mx-auto size-9 justify-center px-0" : "gap-2 px-2.5",
                    )}
                  >
                    {sidebarCollapsed ? (
                      <PanelLeftOpen className="size-[18px] shrink-0" />
                    ) : (
                      <>
                        <PanelLeftClose className="size-[18px] shrink-0" />
                        <span className="truncate">Collapse sidebar</span>
                      </>
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  {sidebarCollapsed ? "Expand" : "Collapse"}
                </TooltipContent>
              </Tooltip>
            </div>
          </aside>

          <main className="min-w-0 flex-1 overflow-x-clip">{children}</main>
        </div>

        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} items={commands} onSearch={searchRecords} />

        <DialogRoot open={helpOpen} onOpenChange={setHelpOpen}>
          <DialogContent>
            <DialogTitle>Help</DialogTitle>
            <DialogDescription>The essentials for getting around UAE Manager.</DialogDescription>
            <div className="mt-4 space-y-4 text-sm">
              <section>
                <h3 className="font-semibold">Getting started</h3>
                <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[13px] leading-5 text-muted-foreground">
                  <li>Create customers under Sales → Customers.</li>
                  <li>Raise an invoice from Sales → Invoices and post it.</li>
                  <li>Record a receipt against the invoice to settle it.</li>
                </ol>
                {isAdministrator ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="mt-3"
                    onClick={async () => {
                      await showSetupChecklistAction(business.id);
                      setHelpOpen(false);
                      // The top-bar setup button re-reads its status and opens its panel.
                      window.dispatchEvent(new Event(OPEN_SETUP_CHECKLIST_EVENT));
                    }}
                  >
                    Show setup checklist
                  </Button>
                ) : null}
              </section>
              <section>
                <h3 className="font-semibold">Keyboard shortcuts</h3>
                <ul className="mt-1.5 space-y-1 text-[13px] leading-5 text-muted-foreground">
                  <li className="flex items-center justify-between gap-4">
                    <span>Open the command palette</span>
                    <kbd className="rounded border border-border bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">{shortcutLabel}</kbd>
                  </li>
                  <li>In the palette: move with ↑ ↓, run with Enter, dismiss with Esc.</li>
                  <li>In document grids: use Tab, Enter, or paste spreadsheet TSV rows directly.</li>
                  <li>On mobile: tap the search icon in the top header bar to open the palette.</li>
                </ul>
              </section>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button press variant="secondary" onClick={() => setHelpOpen(false)}>Close</Button>
            </div>
          </DialogContent>
        </DialogRoot>
      </div>
    </TooltipProvider>
  );
}
