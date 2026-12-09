"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";

/** The query parameter that holds the open settings tab; tabs inside a tab use the next one. */
const SETTINGS_TAB_PARAMS = ["tab", "section", "subsection"] as const;

/** How deep this SettingsTabs is nested inside other SettingsTabs. */
const SettingsTabsDepth = React.createContext(0);

export interface SettingsTab {
  value: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  content: React.ReactNode;
}

/**
 * Tabs for a settings page that groups several related areas. The open tab
 * lives in the URL (`?tab=…`) like DocumentViewLayout, so links, reloads and
 * the Back button land on the right tab. The first tab is the default and is
 * left out of the URL.
 *
 * Pass only the tabs the current user may see; the server page decides that.
 * Every tab stays mounted (hidden when inactive), so switching tabs never
 * throws away unsaved edits and leaving the page still warns about them.
 *
 * Tabs inside a tab (e.g. Numbering's Sales / Purchases inside Document
 * defaults) keep their choice in `?section=…`, so they never replace the
 * outer `?tab=…`.
 */
export function SettingsTabs({
  tabs,
  ariaLabel,
  className,
}: {
  tabs: SettingsTab[];
  ariaLabel: string;
  className?: string;
}) {
  const searchParams = useSearchParams();
  const depth = React.useContext(SettingsTabsDepth);
  const tabParam = SETTINGS_TAB_PARAMS[Math.min(depth, SETTINGS_TAB_PARAMS.length - 1)];
  const defaultTab = tabs[0]?.value ?? "";
  const requested = searchParams.get(tabParam);
  const urlTab = requested && tabs.some((tab) => tab.value === requested) ? requested : defaultTab;
  // Local state keeps the switch instant; the URL is updated alongside it.
  const [activeTab, setActiveTab] = React.useState(urlTab);
  const [syncedUrlTab, setSyncedUrlTab] = React.useState(urlTab);
  if (urlTab !== syncedUrlTab) {
    setSyncedUrlTab(urlTab);
    setActiveTab(urlTab);
  }

  const changeTab = (next: string) => {
    setActiveTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === defaultTab) params.delete(tabParam);
    else params.set(tabParam, next);
    // A nested tab choice belongs to the tab being left.
    for (const deeper of SETTINGS_TAB_PARAMS.slice(depth + 1)) params.delete(deeper);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  };

  if (tabs.length === 1) return <>{tabs[0].content}</>;

  return (
    <Tabs value={activeTab} onValueChange={changeTab} className={cn("space-y-5", className)}>
      <div className="border-b border-border pb-3">
        <TabsList aria-label={ariaLabel} className="no-scrollbar max-w-full overflow-x-auto">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} className="px-3.5 text-[13px]">
              {tab.icon}
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tabs.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} forceMount className="data-[state=inactive]:hidden">
          <SettingsTabsDepth.Provider value={depth + 1}>{tab.content}</SettingsTabsDepth.Provider>
        </TabsContent>
      ))}
    </Tabs>
  );
}
