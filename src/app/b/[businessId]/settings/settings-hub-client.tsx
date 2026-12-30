"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { SearchInput } from "@/components/list-toolbar";
import {
  getVisibleSettingsGroups,
  matchesSettingQuery,
  type ResolvedSettingItem,
} from "@/modules/settings/settings-registry";
import { useApprovalPolicy } from "@/components/permissions-provider";
import type { AccountFeatures } from "@/core/permissions/account-features";
import type { ModuleKey } from "@/core/permissions/module-access";

function SettingRow({ item }: { item: ResolvedSettingItem }) {
  return (
    <li>
      <Link href={item.href} className="group/row flex items-center gap-3 rounded-lg px-3 py-2 transition-colors hover:bg-surface-muted/70">
        <item.icon className="size-4 shrink-0 text-muted-foreground transition-colors group-hover/row:text-primary" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground group-hover/row:text-primary">
          {item.pageTitle ? <span className="text-muted-foreground">{item.pageTitle} › </span> : null}
          {item.title}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/40 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-primary" aria-hidden />
      </Link>
    </li>
  );
}

export function SettingsHubClient({
  businessId,
  isSuperAdmin = false,
  isAdmin = true,
  canBackUp = false,
  modules,
  features,
  initialQuery,
}: {
  businessId: string;
  isSuperAdmin?: boolean;
  isAdmin?: boolean;
  canBackUp?: boolean;
  modules: readonly ModuleKey[];
  features?: AccountFeatures;
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery ?? "");
  const { approvalsEnabled } = useApprovalPolicy();

  const groups = useMemo(
    () => getVisibleSettingsGroups({ businessId, isAdmin, isSuperAdmin, canBackUp, hasSettingsModule: true, modules, features, approvalsEnabled }),
    [businessId, isSuperAdmin, isAdmin, canBackUp, modules, features, approvalsEnabled],
  );

  const searching = query.trim().length > 0;
  const results = useMemo(
    () => (searching ? groups.flatMap((group) => group.searchItems).filter((item) => matchesSettingQuery(item, query)) : []),
    [groups, query, searching],
  );

  const updateQuery = (next: string) => {
    setQuery(next);
    const url = new URL(window.location.href);
    if (next.trim()) url.searchParams.set("q", next);
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", url.toString());
  };

  return (
    <div className="space-y-5">
      <SearchInput
        value={query}
        onChange={updateQuery}
        placeholder="Search settings"
        className="max-w-80"
      />

      {searching ? (
        results.length === 0 ? (
          <EmptyState
            title={`No settings match “${query}”`}
            action={
              <Button variant="secondary" size="sm" onClick={() => updateQuery("")}>
                Clear search
              </Button>
            }
          />
        ) : (
          <section aria-label="Matching settings" className="rounded-xl border border-border bg-surface-raised p-1.5">
            <ul>
              {results.map((item) => (
                <SettingRow key={item.id} item={item} />
              ))}
            </ul>
          </section>
        )
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {groups.filter((group) => !group.elsewhere).map((group) => (
            <section key={group.id} aria-labelledby={`settings-group-${group.id}`} className="rounded-xl border border-border bg-surface-raised">
              <h2 id={`settings-group-${group.id}`} className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold">
                <group.icon className="size-4 text-muted-foreground" aria-hidden />
                {group.category}
              </h2>
              <ul className="p-1.5">
                {group.items.map((item) => (
                  <SettingRow key={item.id} item={item} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
