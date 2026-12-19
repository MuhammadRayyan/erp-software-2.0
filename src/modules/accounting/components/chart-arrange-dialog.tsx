"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { ReorderList } from "@/components/reorder-list";
import { sameOrder } from "@/components/reorder-list-model";
import { accountSectionLabels, type AccountSection } from "../chart-layout";

export type ArrangeGroup = { id: string; name: string; section: AccountSection; accounts: { id: string; name: string }[] };

/** One list of the chart in its new order, as `reorderChartAction` takes it. */
export type ChartReorder = { groups: string[] } | { accounts: { groupId: string; ids: string[] } };

/**
 * The chart's Arrange dialog: per section, its groups in order and, under
 * each group, its accounts in order. Nothing is saved until Save, which
 * passes every list that changed.
 */
export function ChartArrangeDialog({
  open,
  onOpenChange,
  sections,
  groups,
  pending,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sections: readonly AccountSection[];
  /** Every group in chart order, with its accounts in order. */
  groups: readonly ArrangeGroup[];
  pending: boolean;
  onSave: (changes: ChartReorder[]) => void;
}) {
  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="max-w-xl">
        {/* Remounted on each opening, so it starts from the chart as it is. */}
        {open ? <ArrangeBody sections={sections} groups={groups} pending={pending} onCancel={() => onOpenChange(false)} onSave={onSave} /> : null}
      </DialogContent>
    </DialogRoot>
  );
}

function ArrangeBody({
  sections,
  groups,
  pending,
  onCancel,
  onSave,
}: {
  sections: readonly AccountSection[];
  groups: readonly ArrangeGroup[];
  pending: boolean;
  onCancel: () => void;
  onSave: (changes: ChartReorder[]) => void;
}) {
  const initialGroups = () => Object.fromEntries(sections.map((section) => [section, groups.filter((group) => group.section === section).map((group) => group.id)]));
  const initialAccounts = () => Object.fromEntries(groups.map((group) => [group.id, group.accounts.map((account) => account.id)]));
  const [groupOrder, setGroupOrder] = useState<Record<string, string[]>>(initialGroups);
  const [accountOrder, setAccountOrder] = useState<Record<string, string[]>>(initialAccounts);
  const groupById = new Map(groups.map((group) => [group.id, group]));

  function changes(): ChartReorder[] {
    const start = { groups: initialGroups(), accounts: initialAccounts() };
    const result: ChartReorder[] = [];
    for (const section of sections) {
      if (!sameOrder(groupOrder[section] ?? [], start.groups[section] ?? [])) result.push({ groups: groupOrder[section] });
    }
    for (const group of groups) {
      if (!sameOrder(accountOrder[group.id] ?? [], start.accounts[group.id] ?? [])) result.push({ accounts: { groupId: group.id, ids: accountOrder[group.id] } });
    }
    return result;
  }

  return (
    <>
      <DialogTitle>Arrange</DialogTitle>
      <div className="mt-4 max-h-[min(65vh,40rem)] space-y-4 overflow-y-auto pr-1">
        {sections.map((section) => {
          const ids = groupOrder[section] ?? [];
          if (!ids.length) return null;
          const items = ids.map((id) => groupById.get(id)).filter((group): group is ArrangeGroup => Boolean(group)).map((group) => ({ id: group.id, label: group.name }));
          return (
            <section key={section} aria-label={accountSectionLabels[section]}>
              <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{accountSectionLabels[section]}</h3>
              <ReorderList
                items={items}
                ariaLabel={`${accountSectionLabels[section]} groups`}
                onReorder={(order) => setGroupOrder((current) => ({ ...current, [section]: order }))}
                itemProps={(item) => ({ "data-arrange-group": item.label })}
                renderItem={(item) => <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>}
                renderBelow={(item) => {
                  const group = groupById.get(item.id);
                  const order = accountOrder[item.id] ?? [];
                  if (!group || !order.length) return null;
                  const names = new Map(group.accounts.map((account) => [account.id, account.name]));
                  return (
                    <ReorderList
                      items={order.map((id) => ({ id, label: names.get(id) ?? id }))}
                      ariaLabel={`${group.name} accounts`}
                      className="ml-6"
                      onReorder={(next) => setAccountOrder((current) => ({ ...current, [item.id]: next }))}
                      itemProps={(account) => ({ "data-arrange-account": account.label })}
                      renderItem={(account) => <span className="min-w-0 flex-1 truncate">{account.label}</span>}
                    />
                  );
                }}
              />
            </section>
          );
        })}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button press variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button permission="edit" loading={pending} onClick={() => onSave(changes())}>Save changes</Button>
      </div>
    </>
  );
}
