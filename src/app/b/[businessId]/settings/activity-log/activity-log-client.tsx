"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import {
  History,
  Search,
  Calendar,
  User,
  FileText,
  CheckCircle2,
  PlusCircle,
  XCircle,
  Settings,
  Shield,
  Trash2,
  RefreshCw,
  ExternalLink,
  Users,
  Layers,
  Clock,
  Mail,
  CheckCheck,
  Upload,
  Sliders,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { ExportCsvButton } from "@/components/export-csv-button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { formatDate, formatDateTime, getBusinessDateIso, getBusinessTodayIso } from "@/core/format";
import {
  type ActivityLogItem,
  type ListActivityLogsResult,
  type ActivityLogFilters,
  type ActivityLogSettings,
} from "@/modules/activity-log/activity-log-service";
import {
  getActivityLogsAction,
  updateActivityLogSettingsAction,
  runActivityLogCleanupAction,
} from "@/modules/activity-log/actions";

interface ActivityLogClientProps {
  businessId: string;
  initialData: ListActivityLogsResult;
  initialFilters?: ActivityLogFilters;
  usersList: { id: string; name: string; email: string; role: string }[];
  initialRetentionSettings: ActivityLogSettings | null;
  currentUserId: string;
  isAdmin: boolean;
}

const RETENTION_OPTIONS = [
  { value: "30", label: "30 days (1 month)" },
  { value: "60", label: "60 days (2 months)" },
  { value: "90", label: "90 days (recommended)" },
  { value: "180", label: "180 days (6 months)" },
  { value: "365", label: "365 days (1 year)" },
  { value: "730", label: "730 days (2 years)" },
  { value: "2555", label: "2,555 days (7 years · statutory tax)" },
];

const ACTION_OPTIONS = [
  { value: "all", label: "All actions" },
  ...(["posted", "created", "updated", "voided", "deleted", "emailed", "reconciled"] as const).map((action) => ({
    value: action,
    label: action[0].toUpperCase() + action.slice(1),
  })),
  { value: "settings_changed", label: "Settings changed" },
];

const DATE_RANGE_OPTIONS = [
  { value: "all", label: "All time" },
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
] as const;

const ENTITY_TYPE_OPTIONS = [
  { value: "all", label: "All document types" },
  { value: "sales_invoice", label: "Sales invoices", description: "Sales" },
  { value: "sales_quote", label: "Sales quotes", description: "Sales" },
  { value: "sales_order", label: "Sales orders", description: "Sales" },
  { value: "sales_credit_note", label: "Credit notes", description: "Sales" },
  { value: "receipt", label: "Receipts", description: "Sales" },
  { value: "customer", label: "Customers", description: "Sales" },
  { value: "purchase_invoice", label: "Purchase invoices", description: "Purchases" },
  { value: "purchase_quote", label: "Purchase quotes", description: "Purchases" },
  { value: "purchase_order", label: "Purchase orders", description: "Purchases" },
  { value: "debit_note", label: "Debit notes", description: "Purchases" },
  { value: "supplier_payment", label: "Supplier payments", description: "Purchases" },
  { value: "supplier", label: "Suppliers", description: "Purchases" },
  { value: "inventory_item", label: "Inventory items", description: "Inventory & projects" },
  { value: "stock_adjustment", label: "Stock adjustments", description: "Inventory & projects" },
  { value: "project", label: "Projects", description: "Inventory & projects" },
  { value: "account", label: "Chart of accounts", description: "Accounting & operations" },
  { value: "bank_rule", label: "Bank rules", description: "Accounting & operations" },
  { value: "post_dated_cheque", label: "Post-dated cheques", description: "Accounting & operations" },
  { value: "email", label: "Emails", description: "Accounting & operations" },
  { value: "email_dispatch", label: "Email dispatches", description: "Accounting & operations" },
  { value: "financial_lock", label: "Financial lock", description: "Accounting & operations" },
  { value: "user_access", label: "User access", description: "Accounting & operations" },
  { value: "business_profile", label: "Business profile", description: "Accounting & operations" },
  { value: "tax_settings", label: "Tax Settings", description: "Accounting & operations" },
  { value: "custom_field", label: "Custom fields", description: "Accounting & operations" },
  { value: "activity_log_retention", label: "Retention policy", description: "Accounting & operations" },
];

const ACTION_BADGES: Record<string, { tone: "neutral" | "info" | "warning" | "success" | "danger"; icon: typeof CheckCircle2; label: string }> = {
  posted: { tone: "success", icon: CheckCircle2, label: "Posted" },
  created: { tone: "info", icon: PlusCircle, label: "Created" },
  voided: { tone: "danger", icon: XCircle, label: "Voided" },
  deleted: { tone: "danger", icon: Trash2, label: "Deleted" },
  emailed: { tone: "info", icon: Mail, label: "Emailed" },
  reconciled: { tone: "success", icon: CheckCheck, label: "Reconciled" },
  imported: { tone: "neutral", icon: Upload, label: "Imported" },
  settings_changed: { tone: "neutral", icon: Settings, label: "Setting" },
  updated: { tone: "warning", icon: RefreshCw, label: "Updated" },
};

function getActionBadge(action: string) {
  const badge = ACTION_BADGES[action] ?? ACTION_BADGES.updated;
  const Icon = badge.icon;
  return (
    <Badge tone={badge.tone} className="gap-1">
      <Icon className="size-3" aria-hidden="true" /> {badge.label}
    </Badge>
  );
}

function getEntityLink(businessId: string, entityType: string, entityId: string | null) {
  if (!entityId) return null;
  switch (entityType) {
    case "sales_invoice":
      return `/b/${businessId}/sales/invoices/${entityId}`;
    case "receipt":
      return `/b/${businessId}/sales/receipts/${entityId}`;
    case "sales_quote":
      return `/b/${businessId}/sales/quotes/${entityId}`;
    case "sales_order":
      return `/b/${businessId}/sales/orders/${entityId}`;
    case "sales_credit_note":
      return `/b/${businessId}/sales/credit-notes/${entityId}`;
    case "purchase_invoice":
      return `/b/${businessId}/purchases/invoices/${entityId}`;
    case "purchase_quote":
      return `/b/${businessId}/purchases/quotes/${entityId}`;
    case "purchase_order":
      return `/b/${businessId}/purchases/orders/${entityId}`;
    case "supplier_payment":
      return `/b/${businessId}/purchases/payments/${entityId}`;
    case "debit_note":
      return `/b/${businessId}/purchases/debit-notes/${entityId}`;
    case "customer":
      return `/b/${businessId}/customers/${entityId}`;
    case "supplier":
      return `/b/${businessId}/suppliers/${entityId}`;
    case "inventory_item":
      return `/b/${businessId}/inventory/items/${entityId}`;
    case "stock_adjustment":
      return `/b/${businessId}/inventory/adjustments/${entityId}`;
    case "bank_rule":
      return `/b/${businessId}/settings/bank-rules`;
    case "post_dated_cheque":
      return `/b/${businessId}/banking/pdcs`;
    case "email":
    case "email_dispatch":
      return `/b/${businessId}/emails`;
    case "project":
      return `/b/${businessId}/projects/${entityId}`;
    case "account":
      return `/b/${businessId}/accounting/chart-of-accounts`;
    case "business_profile":
      return `/b/${businessId}/settings/business-profile`;
    case "tax_settings":
      return `/b/${businessId}/settings/tax`;
    case "custom_field":
      return `/b/${businessId}/settings/custom-fields`;
    case "financial_lock":
      return `/b/${businessId}/settings/lock-date`;
    case "user_access":
      return `/b/${businessId}/settings/users`;
    case "activity_log_retention":
      return `/b/${businessId}/settings/activity-log`;
    default:
      return null;
  }
}

function getEntityDisplayName(entityType: string) {
  switch (entityType) {
    case "sales_invoice":
      return "Sales invoice";
    case "receipt":
      return "Receipt";
    case "sales_quote":
      return "Sales quote";
    case "sales_order":
      return "Sales order";
    case "sales_credit_note":
      return "Credit note";
    case "purchase_invoice":
      return "Purchase invoice";
    case "purchase_quote":
      return "Purchase quote";
    case "purchase_order":
      return "Purchase order";
    case "supplier_payment":
      return "Supplier payment";
    case "debit_note":
      return "Debit note";
    case "customer":
      return "Customer";
    case "supplier":
      return "Supplier";
    case "inventory_item":
      return "Inventory item";
    case "stock_adjustment":
      return "Stock adjustment";
    case "bank_rule":
      return "Bank rule";
    case "project":
      return "Project";
    case "account":
      return "Chart of accounts";
    case "email":
      return "Email";
    case "email_dispatch":
      return "Email dispatch";
    case "post_dated_cheque":
      return "Post-dated cheque";
    case "financial_lock":
      return "Financial lock";
    case "user_access":
      return "User access";
    case "business_profile":
      return "Business profile";
    case "tax_settings":
      return "Tax Settings";
    case "custom_field":
      return "Custom field";
    case "activity_log_retention":
      return "Retention policy";
    default:
      return entityType
        .split("_")
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
        .join(" ");
  }
}

function getUserInitials(name: string) {
  const parts = name.trim().split(" ");
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function formatDateGroup(isoString: string) {
  const targetDay = getBusinessDateIso(isoString);
  const todayDay = getBusinessTodayIso();
  const yesterdayDay = getBusinessDateIso(new Date(Date.now() - 24 * 60 * 60 * 1000));

  if (targetDay && targetDay === todayDay) return "Today";
  if (targetDay && targetDay === yesterdayDay) return "Yesterday";

  return formatDate(isoString, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatTime(isoString: string) {
  return formatDate(isoString, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ActivityLogClient({
  businessId,
  initialData,
  initialFilters,
  usersList,
  initialRetentionSettings,
  currentUserId,
  isAdmin,
}: ActivityLogClientProps) {
  const [data, setData] = useState<ListActivityLogsResult>(initialData);
  const [isPending, startTransition] = useTransition();
  const { ask, dialog: confirmDialog } = useConfirmDialog();

  // Retention policy state (Admin only)
  const [retentionSettings, setRetentionSettings] = useState<ActivityLogSettings | null>(initialRetentionSettings);
  const [retentionEnabled, setRetentionEnabled] = useState(initialRetentionSettings?.retentionEnabled ?? false);
  const [retentionDays, setRetentionDays] = useState(initialRetentionSettings?.retentionDays ?? 90);
  const [isSavingRetention, setIsSavingRetention] = useState(false);
  const [isPruningLogs, setIsPruningLogs] = useState(false);
  const [showRetentionPanel, setShowRetentionPanel] = useState(false);

  // Filters state
  const [search, setSearch] = useState(initialFilters?.search ?? "");
  const [selectedUser, setSelectedUser] = useState<string>(initialFilters?.userId ?? "all");
  const [selectedAction, setSelectedAction] = useState<string>(initialFilters?.action ?? "all");
  const [selectedEntityType, setSelectedEntityType] = useState<string>(initialFilters?.entityType ?? "all");
  const [dateRange, setDateRange] = useState<"all" | "today" | "7d" | "30d" | "custom">(
    initialFilters?.dateRange ?? "all",
  );
  const filtersRef = useRef<{
    search: string;
    userId: string;
    action: string;
    entityType: string;
    dateRange: "all" | "today" | "7d" | "30d" | "custom";
  }>({
    search: initialFilters?.search ?? "",
    userId: initialFilters?.userId ?? "all",
    action: initialFilters?.action ?? "all",
    entityType: initialFilters?.entityType ?? "all",
    dateRange: initialFilters?.dateRange ?? "all",
  });
  const requestSeqRef = useRef(0);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, []);

  async function handleSaveRetention() {
    try {
      setIsSavingRetention(true);
      const updated = await updateActivityLogSettingsAction(businessId, {
        retentionEnabled,
        retentionDays,
      });
      setRetentionSettings(updated);
      toast.success(
        updated.retentionEnabled
          ? `Automated retention cleanup active (${updated.retentionDays} days).`
          : "Automated retention cleanup disabled. Audit logs will be preserved indefinitely.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update retention policy.");
    } finally {
      setIsSavingRetention(false);
    }
  }

  function handlePruneLogs() {
    ask({
      title: "Purge old activity logs?",
      description: `Permanently purge all activity logs older than ${retentionDays} days? This action cannot be undone.`,
      confirmLabel: "Purge logs",
      tone: "danger",
      onConfirm: async () => {
        setIsPruningLogs(true);
        try {
          const result = await runActivityLogCleanupAction(businessId, retentionDays);
          toast.success(
            result.deletedCount > 0
              ? `Pruned ${result.deletedCount} activity logs older than ${retentionDays} days (${result.cutoffDate.slice(0, 10)}).`
              : `No activity logs found older than ${retentionDays} days to prune.`,
          );
          setRetentionSettings((prev) =>
            prev
              ? {
                  ...prev,
                  lastCleanupAt: result.lastCleanupAt,
                  lastCleanupCount: result.deletedCount,
                }
              : prev,
          );
          const cur = filtersRef.current;
          const refreshed = await getActivityLogsAction(businessId, {
            search: cur.search || undefined,
            userId: cur.userId === "all" ? undefined : cur.userId,
            action: cur.action === "all" ? undefined : cur.action,
            entityType: cur.entityType === "all" ? undefined : cur.entityType,
            dateRange: cur.dateRange,
          });
          setData(refreshed);
        } finally {
          setIsPruningLogs(false);
        }
      },
    });
  }

  function handleFilterChange(newFilters: Partial<ActivityLogFilters>) {
    const merged = {
      search: newFilters.search !== undefined ? newFilters.search : filtersRef.current.search,
      userId: newFilters.userId !== undefined ? newFilters.userId : filtersRef.current.userId,
      action: newFilters.action !== undefined ? newFilters.action : filtersRef.current.action,
      entityType: newFilters.entityType !== undefined ? newFilters.entityType : filtersRef.current.entityType,
      dateRange: (newFilters.dateRange !== undefined ? newFilters.dateRange : filtersRef.current.dateRange) as "all" | "today" | "7d" | "30d" | "custom",
    };
    filtersRef.current = merged;

    const nextFilters: ActivityLogFilters = {
      search: merged.search || undefined,
      userId: merged.userId === "all" ? undefined : merged.userId,
      action: merged.action === "all" ? undefined : merged.action,
      entityType: merged.entityType === "all" ? undefined : merged.entityType,
      dateRange: merged.dateRange,
    };

    const seq = ++requestSeqRef.current;
    startTransition(async () => {
      try {
        const result = await getActivityLogsAction(businessId, nextFilters);
        if (seq === requestSeqRef.current) {
          setData(result);
        }
      } catch (err) {
        console.error("Failed to load activity logs:", err);
      }
    });
  }

  function resetFilters() {
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    filtersRef.current = {
      search: "",
      userId: "all",
      action: "all",
      entityType: "all",
      dateRange: "all",
    };
    setSearch("");
    setSelectedUser("all");
    setSelectedAction("all");
    setSelectedEntityType("all");
    setDateRange("all");
    const seq = ++requestSeqRef.current;
    startTransition(async () => {
      try {
        const result = await getActivityLogsAction(businessId, {});
        if (seq === requestSeqRef.current) {
          setData(result);
        }
      } catch (err) {
        console.error("Failed to reset activity logs:", err);
      }
    });
  }

  const hasActiveFilters =
    Boolean(search) || selectedAction !== "all" || selectedEntityType !== "all" || dateRange !== "all" || (isAdmin && selectedUser !== "all");

  // Group logs by date
  const groupedLogs = useMemo(() => {
    const groups: { dateGroup: string; items: ActivityLogItem[] }[] = [];
    const groupMap = new Map<string, ActivityLogItem[]>();

    for (const log of data.logs) {
      const key = formatDateGroup(log.createdAt);
      if (!groupMap.has(key)) {
        groupMap.set(key, []);
      }
      groupMap.get(key)!.push(log);
    }

    for (const [dateGroup, items] of groupMap.entries()) {
      groups.push({ dateGroup, items });
    }

    return groups;
  }, [data.logs]);

  return (
    <div className="space-y-6">
      {/* Metrics Header */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-lg border border-border bg-surface-raised p-4 transition-all">
          <div className="flex items-center gap-2 text-muted-foreground">
            <History className="size-4 text-primary" />
            <span className="text-xs font-medium uppercase tracking-wider">Total events</span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-foreground">
            {data.metrics.totalCount.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAdmin ? "Across all workspace users" : "Your recorded actions"}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-surface-raised p-4 transition-all">
          <div className="flex items-center gap-2 text-muted-foreground">
            <CheckCircle2 className="size-4 text-success" />
            <span className="text-xs font-medium uppercase tracking-wider">Postings</span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-success">
            {data.metrics.postedCount.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Invoices & payments posted</p>
        </div>

        <div className="rounded-lg border border-border bg-surface-raised p-4 transition-all">
          <div className="flex items-center gap-2 text-muted-foreground">
            <PlusCircle className="size-4 text-info" />
            <span className="text-xs font-medium uppercase tracking-wider">Created</span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-info">
            {data.metrics.createdCount.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Drafts & new records</p>
        </div>

        <div className="rounded-lg border border-border bg-surface-raised p-4 transition-all">
          <div className="flex items-center gap-2 text-muted-foreground">
            <XCircle className="size-4 text-danger" />
            <span className="text-xs font-medium uppercase tracking-wider">Voided</span>
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-danger">
            {data.metrics.voidedCount.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Reversals & cancellations</p>
        </div>

        <div className="rounded-lg border border-border bg-surface-raised p-4 transition-all col-span-2 sm:col-span-1">
          <div className="flex items-center gap-2 text-muted-foreground">
            {isAdmin ? (
              <>
                <Users className="size-4 text-primary" />
                <span className="text-xs font-medium uppercase tracking-wider">Active users</span>
              </>
            ) : (
              <>
                <Settings className="size-4 text-muted-foreground" />
                <span className="text-xs font-medium uppercase tracking-wider">Settings</span>
              </>
            )}
          </div>
          <p className="mt-2 text-2xl font-bold tracking-tight text-foreground">
            {isAdmin ? data.metrics.uniqueUsersCount : data.metrics.settingsCount}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {isAdmin ? "Team members logging actions" : "Configuration updates"}
          </p>
        </div>
      </div>

      {/* Role notice banner if standard user */}
      {!isAdmin && (
        <Callout tone="info" icon={Shield}>
          <p className="font-medium text-foreground">
            Personal audit view ({usersList.find((u) => u.id === currentUserId)?.name || "Your account"})
          </p>
          <p className="text-xs text-muted-foreground">
            You are viewing your personal activity history. Administrator accounts can inspect organization-wide activity across all users.
          </p>
        </Callout>
      )}

      {/* Admin Automated Log Retention & Cleanup Policy */}
      {isAdmin && retentionSettings && (
        <div className="rounded-lg border border-border bg-surface-raised p-4 transition-all">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="grid size-9 place-items-center rounded-lg bg-primary/10 text-primary">
                <Clock className="size-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">
                    Automated log retention & cleanup policy
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      retentionSettings.retentionEnabled
                        ? "bg-success/10 text-success"
                        : "bg-surface-muted text-muted-foreground"
                    }`}
                  >
                    {retentionSettings.retentionEnabled
                      ? `Active · ${retentionSettings.retentionDays} Days`
                      : "Disabled · Indefinite"}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Delete old activity automatically to keep the log small.
                </p>
              </div>
            </div>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setShowRetentionPanel(!showRetentionPanel)}
              className="gap-1.5 self-start sm:self-auto text-xs"
            >
              <Sliders className="size-3.5" />
              <span>{showRetentionPanel ? "Hide policy controls" : "Configure retention"}</span>
            </Button>
          </div>

          {showRetentionPanel && (
            <div className="mt-4 pt-4 border-t border-border/60 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {/* Enable toggle */}
                <div className="flex items-start gap-3 rounded-lg border border-border/60 bg-surface p-3">
                  <Checkbox
                    id="retentionEnabled"
                    checked={retentionEnabled}
                    onCheckedChange={(checked) => setRetentionEnabled(checked === true)}
                    className="mt-0.5"
                  />
                  <div>
                    <label htmlFor="retentionEnabled" className="text-xs font-semibold text-foreground cursor-pointer">
                      Enable automated retention
                    </label>
                  </div>
                </div>

                {/* Duration selector */}
                <div className="rounded-lg border border-border/60 bg-surface p-3 space-y-1">
                  <label htmlFor="retentionDays" className="text-xs font-semibold text-foreground">
                    Retention window
                  </label>
                  <Select
                    id="retentionDays"
                    ariaLabel="Retention window"
                    size="sm"
                    value={String(retentionDays)}
                    onValueChange={(value) => setRetentionDays(Number(value))}
                    options={RETENTION_OPTIONS}
                  />
                </div>

                {/* Status info */}
                <div className="rounded-lg border border-border/60 bg-surface p-3 flex flex-col justify-between">
                  <div>
                    <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                      Pruning telemetry
                    </span>
                    <p className="text-xs text-foreground mt-1">
                      {retentionSettings.lastCleanupAt
                        ? `Last pruned: ${formatDateTime(retentionSettings.lastCleanupAt)}`
                        : "No manual or automated pruning recorded"}
                    </p>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {retentionSettings.lastCleanupCount} records pruned in latest cycle
                  </p>
                </div>
              </div>

              {/* Actions row */}
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-border/40">
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handlePruneLogs}
                    loading={isPruningLogs}
                    className="text-xs gap-1.5 text-danger hover:text-danger hover:bg-danger/10"
                  >
                    <Trash2 className="size-3.5" />
                    <span>Prune expired logs now</span>
                  </Button>
                  <Button permission={"save"}
                    variant="primary"
                    size="sm"
                    onClick={handleSaveRetention}
                    loading={isSavingRetention}
                    className="text-xs"
                  >
                    Save changes
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Filter and Control Toolbar */}
      <div className="rounded-lg border border-border bg-surface-raised p-4 space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {/* Search box */}
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search by document #, customer, summary, or user…"
              value={search}
              onChange={(e) => {
                const val = e.target.value;
                setSearch(val);
                if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
                searchDebounceRef.current = setTimeout(() => {
                  handleFilterChange({ search: val });
                }, 300);
              }}
              className="pl-9 text-sm"
            />
          </div>

          {/* Action buttons */}
          <div className="flex items-center gap-2">
            <ExportCsvButton
              size="sm"
              filename={`activity-logs-${getBusinessTodayIso()}.csv`}
              data={data.logs}
              totalCount={data.metrics.totalCount}
              columns={[
                { header: "Timestamp", accessorKey: "createdAt" },
                { header: "User Name", accessorKey: "userName" },
                { header: "User Email", accessorKey: "userEmail" },
                { header: "Action", accessorKey: "action" },
                { header: "Entity Type", accessorKey: "entityType" },
                { header: "Entity Number", accessorFn: (r) => r.entityNumber ?? "" },
                { header: "Summary", accessorKey: "summary" },
                { header: "IP Address", accessorFn: (r) => r.ipAddress ?? "" },
              ]}
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={resetFilters}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Reset
            </Button>
          </div>
        </div>

        {/* Filter dropdowns & pills */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/60">
          {/* User selector for Admin */}
          {isAdmin && (
            <div className="flex w-56 items-center gap-1.5">
              <User className="size-3.5 text-muted-foreground" />
              <Select searchable
                ariaLabel="Team member"
                size="sm"
                value={selectedUser}
                onValueChange={(value) => {
                  setSelectedUser(value);
                  handleFilterChange({ userId: value });
                }}
                options={[
                  { value: "all", label: "All team members" },
                  ...usersList.map((u) => ({ value: u.id, label: `${u.name} (${u.role === "administrator" ? "Admin" : "Standard"})` })),
                ]}
              />
            </div>
          )}

          {/* Entity Type selector */}
          <div className="flex w-56 items-center gap-1.5">
            <Layers className="size-3.5 text-muted-foreground" />
            <Select
              ariaLabel="Document type"
              size="sm"
              value={selectedEntityType}
              onValueChange={(value) => {
                setSelectedEntityType(value);
                handleFilterChange({ entityType: value });
              }}
              options={ENTITY_TYPE_OPTIONS}
            />
          </div>

          {/* Action selector */}
          <div className="flex w-44 items-center gap-1.5">
            <Select
              ariaLabel="Action"
              size="sm"
              value={selectedAction}
              onValueChange={(value) => {
                setSelectedAction(value);
                handleFilterChange({ action: value });
              }}
              options={ACTION_OPTIONS}
            />
          </div>

          {/* Date range */}
          <div className="ml-auto flex items-center gap-1.5">
            <Calendar className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <SegmentedControl
              ariaLabel="Date range"
              value={dateRange === "custom" ? null : dateRange}
              onValueChange={(range) => {
                setDateRange(range);
                handleFilterChange({ dateRange: range });
              }}
              options={DATE_RANGE_OPTIONS}
            />
          </div>
        </div>
      </div>

      {/* Activity Timeline Feed */}
      <div className="space-y-6">
        {isPending ? (
          <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
            <RefreshCw className="mr-2 size-4 animate-spin text-primary" />
            Loading activity history…
          </div>
        ) : groupedLogs.length === 0 ? (
          <EmptyState
            icon={<History className="mx-auto mb-3 size-7 text-muted-foreground" />}
            title="No activity logs found"
            description={
              hasActiveFilters
                ? "Try clearing filters or search terms to inspect more events."
                : "Actions taken across invoices, receipts, and settings will appear here automatically."
            }
            action={
              hasActiveFilters ? (
                <Button variant="secondary" size="sm" onClick={resetFilters}>
                  Clear all filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          groupedLogs.map((group) => (
            <div key={group.dateGroup} className="space-y-3">
              {/* Sticky day header */}
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {group.dateGroup}
                </span>
                <div className="h-px flex-1 bg-border/60" />
                <span className="text-[11px] text-muted-foreground">
                  {group.items.length} {group.items.length === 1 ? "event" : "events"}
                </span>
              </div>

              {/* Event Cards */}
              <div className="space-y-2">
                {group.items.map((log) => {
                  const link = getEntityLink(businessId, log.entityType, log.entityId);

                  return (
                    <div
                      key={log.id}
                      className="group relative rounded-lg border border-border bg-surface-raised p-4 transition-all hover:border-border-strong hover:shadow-xs"
                    >
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        {/* User, Action, Entity badges */}
                        <div className="flex flex-wrap items-center gap-2">
                          {/* User Avatar */}
                          <div
                            className="grid size-7 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
                            title={`${log.userName} (${log.userEmail})`}
                          >
                            {getUserInitials(log.userName)}
                          </div>

                          <span className="text-sm font-semibold text-foreground">
                            {log.userName}
                          </span>

                          <span className="text-xs text-muted-foreground">
                            ({log.userEmail})
                          </span>

                          {/* Action Badge */}
                          {getActionBadge(log.action)}

                          {/* Entity Type Badge */}
                          <span className="rounded bg-surface-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                            {getEntityDisplayName(log.entityType)}
                          </span>

                          {/* Clickable Entity Link if available */}
                          {link && log.entityNumber && (
                            <Link
                              href={link}
                              className="inline-flex items-center gap-1 rounded bg-primary/5 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/10 transition-colors"
                            >
                              <FileText className="size-3" />
                              <span>{log.entityNumber}</span>
                              <ExternalLink className="size-2.5 opacity-60" />
                            </Link>
                          )}
                        </div>

                        {/* Timestamp */}
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <time title={log.createdAt}>{formatTime(log.createdAt)}</time>
                          {log.ipAddress && (
                            <span className="hidden text-[11px] opacity-75 sm:inline">
                              IP: {log.ipAddress}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Summary description */}
                      <p className="mt-2 text-sm text-foreground/90 leading-relaxed">
                        {log.summary}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
      {confirmDialog}
    </div>
  );
}
