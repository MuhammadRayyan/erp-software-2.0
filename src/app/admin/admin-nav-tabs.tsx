"use client";

import { TabNav } from "@/components/ui/tab-indicator";
import { usePathname, useSearchParams } from "next/navigation";
import { Activity, Building2, Shield, UserCheck } from "lucide-react";
import { cn } from "@/lib/cn";

export interface AdminNavTabsProps {
  currentTab?: "tenants" | "businesses" | "audit" | "engine-health";
  counts?: {
    tenants?: number;
    businesses?: number;
    audit?: number;
  };
}

export function AdminNavTabs({ currentTab, counts }: AdminNavTabsProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const resolvedTab: "tenants" | "businesses" | "audit" | "engine-health" =
    currentTab ??
    (pathname.startsWith("/admin/engine-health")
      ? "engine-health"
      : searchParams.get("tab") === "businesses"
        ? "businesses"
        : searchParams.get("tab") === "audit"
          ? "audit"
          : "tenants");

  const tabs = [
    {
      id: "tenants" as const,
      href: "/admin?tab=tenants",
      label: "Account Holders (Tenants)",
      count: counts?.tenants,
      icon: UserCheck,
    },
    {
      id: "businesses" as const,
      href: "/admin?tab=businesses",
      label: "All Workspaces",
      count: counts?.businesses,
      icon: Building2,
    },
    {
      id: "audit" as const,
      href: "/admin?tab=audit",
      label: "Platform Audit Log",
      count: counts?.audit,
      icon: Shield,
    },
    {
      id: "engine-health" as const,
      href: "/admin/engine-health",
      label: "Engine Health",
      icon: Activity,
      iconColor: "text-success",
    },
  ];

  return (
    <TabNav
      ariaLabel="Admin Navigation Tabs"
      active={resolvedTab}
      className="bg-surface/50"
      innerClassName="mx-auto w-full max-w-7xl px-4 sm:px-6"
      itemClassName="text-sm"
      items={tabs.map((tab) => {
        const Icon = tab.icon;
        return {
          key: tab.id,
          href: tab.href,
          label: (
            <>
              <Icon className={cn("size-4", tab.iconColor ?? (resolvedTab === tab.id ? "text-primary" : "text-muted-foreground"))} />
              <span>{tab.label}</span>
              {typeof tab.count === "number" && <span className="text-xs font-normal text-muted-foreground">({tab.count})</span>}
            </>
          ),
        };
      })}
    />
  );
}
