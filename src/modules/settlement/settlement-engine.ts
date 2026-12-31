import type { VoidOptions } from "@/modules/settlement/settlement-service";
import type { VoidDay } from "@/modules/accounting/services/void-day-service";
import type Database from "better-sqlite3";
import { reapplySourceNotes, type ReappliedCredit } from "./note-credit";
import {
  createSettlement,
  deleteDraftSettlement,
  postPendingSettlement,
  revertPendingSettlementToDraft,
  submitOrPostDraftSettlement,
  updateSettlement,
  voidSettlement,
  type SettlementConfig,
} from "./settlement-service";

export type SettlementResult = {
  id: string;
  paymentNumber: string;
  partyId: string;
  amountMinor: number;
  baseAmountMinor: number;
  currencyCode: string;
  documentStatus: string;
  /** Of a receipt or payment: what it did not settle. */
  unallocatedMinor?: number;
};

/** What a document settles or pays back, by number, for its activity entry. */
export type SettledLine = { number: string; amountMinor: number };

export type SettlementUpdate<Line extends SettledLine = SettledLine> = {
  id: string;
  paymentNumber: string;
  partyId: string;
  documentStatus: string;
  currencyCode: string;
  amountMinor: number;
  before: { party_id: string; date: string; bank_account_id: string; amount_minor: number; currency_code: string };
  changed: boolean;
  /** Its journal entry was overwritten. */
  amendment: { entryNumber: string } | null;
  settled: { before: Line[]; after: Line[] } | null;
};

type ResolveStatus = (baseAmountMinor: number) => "posted" | "pending_approval";

/**
 * What a money document does to its rows and the ledger: receipts and payments
 * (`allocationEngine`, on settlement-service.ts) and refunds
 * (refund-service.ts). Permission, approval, activity and attachments are
 * added once for all of them by settlement-document-service.ts. Every command
 * runs inside the caller's transaction. A command that takes money off
 * documents, or gives a note credit back, returns the credit notes that cover
 * their own invoice again.
 */
export type SettlementEngine<Line extends SettledLine = SettledLine> = {
  side: "customer" | "supplier";
  table: string;
  numberColumn: string;
  partyColumn: string;
  create: (sqlite: Database.Database, data: never, userId: string, options: { resolveStatus: ResolveStatus; capBusinessId: string }) => SettlementResult;
  update: (sqlite: Database.Database, id: string, data: never, options: { assertMayChangePosted: (baseAmountMinor: number) => void }) => { updated: SettlementUpdate<Line>; reapplied: ReappliedCredit[] };
  postPending: (sqlite: Database.Database, id: string) => void;
  revertToDraft: (sqlite: Database.Database, id: string) => void;
  submitOrPostDraft: (sqlite: Database.Database, id: string, resolveStatus: ResolveStatus) => SettlementResult;
  deleteDraft: (sqlite: Database.Database, id: string) => { id: string; paymentNumber: string; partyId: string };
  void: (sqlite: Database.Database, id: string, options?: VoidOptions) => { reapplied: ReappliedCredit[]; day: VoidDay };
};

/** The engine of receipts (customers) and payments (suppliers). */
export function allocationEngine(config: SettlementConfig): SettlementEngine {
  const shares = (sqlite: Database.Database, id: string) => new Map((sqlite.prepare(`
    SELECT ${config.documentIdColumn} AS id, foreign_amount_allocated AS amount FROM ${config.allocationTable} WHERE ${config.allocationPaymentIdColumn} = ?
  `).all(id) as { id: string; amount: number }[]).map((row) => [row.id, row.amount]));
  return {
    side: config.partyType,
    table: config.paymentTable,
    numberColumn: config.paymentNumberColumn,
    partyColumn: config.partyIdColumn,
    create: (sqlite, data, userId, options) => createSettlement(sqlite, config, data, userId, options),
    update: (sqlite, id, data, options) => {
      const before = shares(sqlite, id);
      const updated = updateSettlement(sqlite, config, id, data, options);
      if (!updated.changed || updated.documentStatus !== "posted") return { updated, reapplied: [] };
      const after = shares(sqlite, id);
      const reduced = [...before].filter(([documentId, amount]) => (after.get(documentId) ?? 0) < amount).map(([documentId]) => documentId);
      return { updated, reapplied: reapplySourceNotes(sqlite, config, reduced) };
    },
    postPending: (sqlite, id) => postPendingSettlement(sqlite, config, id),
    revertToDraft: (sqlite, id) => revertPendingSettlementToDraft(sqlite, config, id),
    submitOrPostDraft: (sqlite, id, resolveStatus) => submitOrPostDraftSettlement(sqlite, config, id, resolveStatus),
    deleteDraft: (sqlite, id) => deleteDraftSettlement(sqlite, config, id),
    void: (sqlite, id, options) => {
      const documents = [...shares(sqlite, id).keys()];
      const day = voidSettlement(sqlite, config, id, options);
      return { reapplied: reapplySourceNotes(sqlite, config, documents), day };
    },
  };
}
