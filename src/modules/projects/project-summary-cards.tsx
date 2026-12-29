"use client";

import { useCardVisibility } from "@/components/card-customization";
import { formatMoney } from "@/core/format";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import type { ProjectSummaryCard } from "./project-summary";

/**
 * The project overview's summary cards that are switched on. Rows wrap and
 * each row's cards share its width, so no row is left with an empty cell.
 * With `opens` (for who may see reports), Income and Expenses open the ledger lines behind them.
 */
export function ProjectSummaryCards({ cards, currency, opens }: { cards: ProjectSummaryCard[]; currency: string; opens?: { businessId: string; projectId: string } }) {
  const isVisible = useCardVisibility();
  const visible = cards.filter((card) => isVisible(card.id));
  if (visible.length === 0) return null;
  return (
    <dl aria-label="Project summary" className="flex flex-wrap gap-px overflow-hidden rounded-lg border border-border bg-border">
      {visible.map((card) => (
        <div key={card.id} className="min-w-40 flex-1 bg-surface-raised px-4 py-3">
          <dt className="text-xs text-muted-foreground">{card.label}</dt>
          <dd className="money mt-1 text-base font-semibold">
            {opens && card.lines && card.valueMinor !== 0
              ? <ReportDrilldownButton businessId={opens.businessId} currency={currency} label={formatMoney(card.valueMinor, currency)} title="Show entries" className="cursor-pointer text-primary hover:underline" query={{ kind: "project", projectId: opens.projectId, lineKey: card.lines }} />
              : formatMoney(card.valueMinor, currency)}
          </dd>
          {card.note ? <dd className="mt-1 text-xs text-muted-foreground">{card.note}</dd> : null}
        </div>
      ))}
    </dl>
  );
}
