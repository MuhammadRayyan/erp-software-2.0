import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency } from "@/modules/currency/currency";
import { maySeeCosts } from "@/modules/inventory/item-costs";
import { changesBetween, type HistoryChange } from "./history-changes";
import { contentHash, readHistory, readVersion, type DocumentVersion, type HistoryAction, type HistoryType } from "./history-service";

/** Documents of stock: their entries say what the goods cost, some also a field of their own. */
const COSTED: ReadonlySet<HistoryType> = new Set(["delivery_note", "goods_receipt", "stock_adjustment"]);

/** A version for somebody who may not see what goods were bought for: quantities, dates and words stay, amounts of cost go. */
function withoutCosts(version: DocumentVersion): DocumentVersion {
  const row = (from: Record<string, unknown>) => ("unit_cost_minor" in from ? { ...from, unit_cost_minor: null } : from);
  return {
    ...version,
    header: version.header && row(version.header),
    children: Object.fromEntries(Object.entries(version.children).map(([table, rows]) => [table, rows.map(row)])),
    entries: version.entries.map((entry) => ({ ...entry, lines: [] })),
  };
}

export type HistoryStep = { id: string; revision: number; action: HistoryAction; reason: string | null; userName: string; at: string; number: string; changes: HistoryChange[]; before: DocumentVersion };

/** What happened to a posted document, newest first: each change with what it changed, and the document as it was before. */
export function getDocumentHistory(businessId: string, userId: string, type: HistoryType, id: string): HistoryStep[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const kept = readHistory(sqlite, type, id);
  if (!kept.length) return [];
  const now = readVersion(sqlite, type, id);
  const hidden = COSTED.has(type) && !maySeeCosts(businessId, userId);
  const seen = (version: DocumentVersion) => (hidden ? withoutCosts(version) : version);
  const base = getBaseCurrency(sqlite).code;
  return kept.flatMap(({ version, contentHash: hash, ...step }, index) => {
    const next = kept[index + 1]?.version ?? now;
    if (step.action === "edited" && next && contentHash(next) === hash) return [];
    return [{ ...step, before: seen(version), changes: step.action === "edited" && next ? changesBetween(seen(version), seen(next), base) : [] }];
  }).reverse();
}

/** False once the document was deleted: then only its history is left. */
export const isStillThere = (businessId: string, userId: string, type: HistoryType, id: string) =>
  readVersion(getBusinessDb(businessId, userId).sqlite, type, id) !== null;
