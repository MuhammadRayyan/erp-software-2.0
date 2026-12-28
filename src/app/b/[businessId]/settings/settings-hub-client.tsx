"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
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

function SettingRow({ item, showSections = false }: { item: ResolvedSettingItem; showSections?: boolean }) {
  const sections = showSections ? item.sections ?? [] : [];
  return (
    <li className="group/row relative flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-surface-muted/70">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-muted-foreground transition-colors group-hover/row:border-primary/30 group-hover/row:text-primary">
        <item.icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {/* The title link covers the whole row; section links sit above it. */}
          <Link href={item.href} className="min-w-0 truncate text-sm font-medium text-foreground after:absolute after:inset-0 after:rounded-lg group-hover/row:text-primary">
            {item.pageTitle ? <span className="text-muted-foreground">{item.pageTitle} › </span> : null}
            {item.title}
          </Link>
          {item.badge && (
            <Badge tone={item.tone ?? "neutral"} className="shrink-0 px-1.5 py-0 text-[10px] font-medium leading-tight">
              {item.badge}
            </Badge>
          )}
        </div>
        {sections.length > 0 && (
          <ul className="relative z-10 mt-0.5 flex flex-wrap items-center text-xs text-muted-foreground">
            {sections.map((section, index) => (
              <li key={section.id} className="flex items-center">
                {index > 0 && <span aria-hidden className="px-1.5 text-muted-foreground/50">·</span>}
                <Link href={section.href} className="transition-colors hover:text-primary hover:underline">
                  {section.title}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground/40 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-primary" aria-hidden />
    </li>
  );
}

export function SettingsHubClient({
  businessId,
  vatRegistered,
  isSuperAdmin = false,
  isAdmin = true,
  canBackUp = false,
  modules,
  features,
  initialQuery,
}: {
  businessId: string;
  vatRegistered: boolean;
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
    () => getVisibleSettingsGroups({ businessId, vatRegistered, isAdmin, isSuperAdmin, canBackUp, hasSettingsModule: true, modules, features, approvalsEnabled }),
    [businessId, vatRegistered, isSuperAdmin, isAdmin, canBackUp, modules, features, approvalsEnabled],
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
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={`settings-group-${group.id}`} className="rounded-xl border border-border bg-surface-raised">
              <h2 id={`settings-group-${group.id}`} className="flex items-center gap-2 border-b border-border px-4 py-3 text-sm font-semibold">
                <group.icon className="size-4 text-muted-foreground" aria-hidden />
                {group.category}
              </h2>
              <ul className="p-1.5">
                {group.items.map((item) => (
                  <SettingRow key={item.id} item={item} showSections />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
