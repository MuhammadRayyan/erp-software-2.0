import { listPreferences } from "@/modules/preferences/preference-service";
import { BUSINESS_LIST_PREFERENCE_KEYS } from "@/core/businesses/business-list-preferences";
import { EmptyState } from "@/components/empty-state";
import { PreferencesResetCard } from "@/modules/preferences/preferences-reset-card";

/** Display preferences (column visibility, KPI cards) stored for this user in this business. */
export function DisplayPreferencesSection({ businessId, userId }: { businessId: string; userId: string }) {
  const preferences = listPreferences(businessId, userId);
  const entries = Object.entries(preferences)
    .filter(([key]) => !BUSINESS_LIST_PREFERENCE_KEYS.includes(key))
    .sort(([a], [b]) => a.localeCompare(b));
  const decoded = entries.map(([key, value]) => {
    if (!key.startsWith("cols.")) return { key, value, decoded: null };
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return { key, value, decoded: parsed as Record<string, unknown> };
      }
    } catch {
      // Ignore — fall through to raw display.
    }
    return { key, value, decoded: null };
  });

  return (
    <div>
      <PreferencesResetCard businessId={businessId} count={entries.length} />

      <section aria-label="Saved preferences" className="mt-6">
        <h2 className="mb-3 text-sm font-medium">Saved preferences</h2>
        {decoded.length === 0 ? (
          <EmptyState
            title="No saved preferences"
            description="Columns and cards you hide on lists and the overview are remembered here."
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface-raised">
            {decoded.map((entry) => (
              <li key={entry.key} className="px-4 py-3">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                  <code className="text-[12px] font-medium text-foreground">{entry.key}</code>
                  {entry.decoded ? (
                    <code className="text-[11px] text-muted-foreground">
                      {Object.values(entry.decoded).filter((v) => v === false).length} hidden column(s)
                    </code>
                  ) : (
                    <code className="text-[11px] text-muted-foreground truncate max-w-[60%]">{entry.value}</code>
                  )}
                </div>
                {entry.decoded && (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {Object.entries(entry.decoded)
                      .filter(([, v]) => v === false)
                      .map(([col]) => (
                        <li
                          key={col}
                          className="rounded-md bg-surface-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                        >
                          {col} hidden
                        </li>
                      ))}
                    {Array.isArray(entry.decoded.$order) && (
                      <li className="rounded-md bg-surface-muted px-2 py-0.5 text-[11px] text-muted-foreground">Column order changed</li>
                    )}
                    {Object.entries(entry.decoded).filter(([, v]) => v === false).length === 0 && (
                      <li className="text-[11px] text-muted-foreground">All columns visible</li>
                    )}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
