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

function SettingRow({ item, showSections = false }: { item: ResolvedSettingItem; showSections?: boolean }) {
  return (
    <li>
      <Link
        href={item.href}
        className="group flex items-center gap-3 rounded-md px-2.5 py-2 transition-colors hover:bg-surface-muted"
      >
        <item.icon className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground group-hover:text-primary">
          {item.pageTitle ? <span className="text-muted-foreground">{item.pageTitle} › </span> : null}
          {item.title}
        </span>
        {item.badge && (
          <Badge tone={item.tone ?? "neutral"} className="shrink-0 px-1.5 py-0 text-[10px] font-medium leading-tight">
            {item.badge}
          </Badge>
        )}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
      </Link>
      {showSections && item.sections?.length ? (
        <ul className="mb-1 ms-[2.15rem] flex flex-wrap gap-x-3 gap-y-0.5 pe-2">
          {item.sections.map((section) => (
            <li key={section.id}>
              <Link href={section.href} className="text-xs text-muted-foreground transition-colors hover:text-primary hover:underline">
                {section.title}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function SettingsHubClient({
  businessId,
  vatRegistered,
  isSuperAdmin = false,
  isAdmin = true,
  initialQuery,
}: {
  businessId: string;
  vatRegistered: boolean;
  isSuperAdmin?: boolean;
  isAdmin?: boolean;
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery ?? "");

  const groups = useMemo(
    () => getVisibleSettingsGroups({ businessId, vatRegistered, isAdmin, isSuperAdmin, hasSettingsModule: true }),
    [businessId, vatRegistered, isSuperAdmin, isAdmin],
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
        className="w-full sm:w-full md:w-full"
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
          <section className="rounded-xl border border-border bg-surface-raised p-2">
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
            <section key={group.id} className="rounded-xl border border-border bg-surface-raised p-2">
              <h2 className="px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.category}
              </h2>
              <ul>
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
