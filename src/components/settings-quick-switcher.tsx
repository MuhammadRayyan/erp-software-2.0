"use client";

import { useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { usePermissions } from "@/components/permissions-provider";
import { getFlatSettingsItems } from "@/modules/settings/settings-registry";

export function SettingsQuickSwitcher({ businessId }: { businessId: string }) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const tab = useSearchParams()?.get("tab") ?? "";
  const { isAdministrator, isSuperAdmin, hasSettingsModule } = usePermissions();

  const items = useMemo(
    () =>
      getFlatSettingsItems({
        businessId,
        isAdmin: isAdministrator,
        isSuperAdmin,
        hasSettingsModule,
      }),
    [businessId, isAdministrator, isSuperAdmin, hasSettingsModule],
  );

  const options = useMemo<ComboboxOption[]>(
    () =>
      items.map((item) => ({
        value: item.href,
        label: item.title,
        description: item.subtitle,
        badge: item.groupShortLabel,
        keywords: item.keywords.split(/\s+/).filter(Boolean),
      })),
    [items],
  );

  // Grouped settings pages open a tab with ?tab=…; match that entry first, then the page itself.
  const activeValue = useMemo(() => {
    const withTab = tab ? items.find((item) => item.href === `${pathname}?tab=${tab}`) : undefined;
    const match =
      withTab ??
      items.find((item) => !item.href.includes("?") && (pathname === item.href || pathname.startsWith(`${item.href}/`)));
    return match?.href ?? "";
  }, [items, pathname, tab]);

  if (options.length === 0) return null;

  return (
    <div className="w-56 sm:w-64">
      <Combobox
        options={options}
        value={activeValue}
        onValueChange={(nextHref) => {
          if (nextHref && nextHref !== activeValue) {
            router.push(nextHref);
          }
        }}
        size="sm"
        align="end"
        ariaLabel="Jump to setting"
        placeholder="Jump to setting…"
        searchPlaceholder="Search settings…"
        emptyText="No matching settings."
        contentClassName="w-[320px]"
      />
    </div>
  );
}
