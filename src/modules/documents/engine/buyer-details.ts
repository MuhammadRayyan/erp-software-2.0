import "server-only";

import type Database from "better-sqlite3";
import { isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { formatPartyAddress } from "@/modules/shared/party-identity";
import { customerSnapshot, isCustomerAddress, type PartySnapshot } from "@/modules/shared/document-party-snapshot";
import { isVatSourceLocked } from "@/modules/tax/tax-lock-service";

/**
 * The customer's name, TRN and address on a posted sales invoice or credit
 * note: one place, which the paper prints and the e-invoice is made from.
 *
 * They stay as they were when it was posted, because the customer holds the
 * paper. A correction reaches it when a person asks for it: Edit and Save, "Use
 * the new ones" on its page, or "Check again" of its e-invoice. What was missing
 * is filled in by itself: nothing on the paper is replaced by that, and an
 * e-invoice may wait for it. Neither happens in a closed period or a finalized
 * VAT return, nor after the e-invoice was sent (the database refuses that).
 */

type Sqlite = Database.Database;
export type BuyerSource = "sales_invoice" | "sales_credit_note";

const TABLES = {
  sales_invoice: { table: "sales_invoices", date: "invoice_date" },
  sales_credit_note: { table: "sales_credit_notes", date: "date" },
} as const;

type Paper = PartySnapshot & { customerId: string; status: string; date: string; taxDate: string };

function paperOf(sqlite: Sqlite, source: BuyerSource, id: string): Paper | undefined {
  const { table, date } = TABLES[source];
  return sqlite.prepare(`SELECT COALESCE(customer_legal_name, '') AS legalName, COALESCE(customer_trn, '') AS trn, COALESCE(customer_address, '') AS address,
      customer_id AS customerId, document_status AS status, ${date} AS date, COALESCE(NULLIF(tax_date, ''), ${date}) AS taxDate FROM ${table} WHERE id = ?`).get(id) as Paper | undefined;
}

const PARTS = ["legalName", "trn", "address"] as const;
/** Whether taking `next` changes what the paper says. The customer's present address in the older order of its words is no change. */
const differs = (sqlite: Sqlite, part: (typeof PARTS)[number], next: PartySnapshot, paper: Paper) =>
  next[part] !== paper[part] && !(part === "address" && isCustomerAddress(sqlite, paper.customerId, paper.address));
/** Not on the paper yet. A customer without an address is printed with his country alone, which is no address either. */
function missing(sqlite: Sqlite, part: (typeof PARTS)[number], paper: Paper) {
  if (!paper[part]) return true;
  if (part !== "address") return false;
  const countryCode = sqlite.prepare("SELECT country_code FROM customers WHERE id = ?").pluck().get(paper.customerId) as string | null;
  return paper.address === formatPartyAddress({ countryCode });
}

/** Whether its period keeps the customer as he was. */
export const buyerIsHeld = (sqlite: Sqlite, source: BuyerSource, document: { id: string; date: string; taxDate: string }) =>
  isDateLocked(sqlite, document.date) || isVatSourceLocked(sqlite, source, document.id, document.taxDate);

/** What the paper says with the customer's present details: all of them, or only those that were missing. */
function details(sqlite: Sqlite, source: BuyerSource, id: string, paper: Paper, ask: boolean): PartySnapshot & { changed: boolean } {
  const held = buyerIsHeld(sqlite, source, { id, ...paper });
  const present = customerSnapshot(sqlite, paper.customerId);
  const part = (name: (typeof PARTS)[number]) => (!held && (ask || missing(sqlite, name, paper)) ? present[name] : paper[name]);
  const buyer = { legalName: part("legalName"), trn: part("trn"), address: part("address") };
  return { ...buyer, changed: PARTS.some((name) => differs(sqlite, name, buyer, paper)) };
}

/** What to print on a document that is saved again. `changed`: a posted one gets other details of the same customer (`logBuyerDetails`). */
export function buyerOnSave(sqlite: Sqlite, source: BuyerSource, id: string, customerId: string): PartySnapshot & { changed: boolean } {
  const paper = paperOf(sqlite, source, id);
  return paper?.status === "posted" && paper.customerId === customerId ? details(sqlite, source, id, paper, true) : { ...customerSnapshot(sqlite, customerId), changed: false };
}

/** The customer has other details now than the ones on this document. */
export function buyerDiffers(sqlite: Sqlite, source: BuyerSource, id: string): boolean {
  const paper = paperOf(sqlite, source, id);
  if (!paper) return false;
  const present = customerSnapshot(sqlite, paper.customerId);
  return PARTS.some((part) => differs(sqlite, part, present, paper));
}

/** They differ, and this posted document could take them over. */
export function buyerCanBeUpdated(sqlite: Sqlite, source: BuyerSource, id: string): boolean {
  const paper = paperOf(sqlite, source, id);
  return paper?.status === "posted" && buyerDiffers(sqlite, source, id) && !buyerIsHeld(sqlite, source, { id, ...paper });
}

export function logBuyerDetails(sqlite: Sqlite, businessId: string, actor: { userId: string; userName?: string; userEmail?: string }, source: BuyerSource, id: string, number: string) {
  recordActivity(businessId, {
    ...actor, action: "updated", entityType: source, entityId: id, entityNumber: number,
    summary: `Took the customer's present name, TRN and address onto ${source === "sales_invoice" ? "sales invoice" : "sales credit note"} ${number}`, sqlite,
  });
}

/**
 * Brings the customer's present details onto a posted document. `ask`: a person
 * asked for them; otherwise only what is missing on it is filled in. Returns
 * what the document then has, and whether anything changed.
 */
export function bringBuyerUpToDate(sqlite: Sqlite, source: BuyerSource, id: string, ask: boolean): { buyer: PartySnapshot; changed: boolean; /** The address is the customer's present one. */ presentAddress: boolean; /** Its period keeps the customer as he was. */ held: boolean } | null {
  const paper = paperOf(sqlite, source, id);
  if (!paper || paper.status !== "posted") return null;
  const { changed, ...buyer } = details(sqlite, source, id, paper, ask);
  if (changed) {
    sqlite.prepare(`UPDATE ${TABLES[source].table} SET customer_legal_name = ?, customer_trn = ?, customer_address = ?, updated_at = ? WHERE id = ?`)
      .run(buyer.legalName || null, buyer.trn || null, buyer.address || null, new Date().toISOString(), id);
  }
  return { buyer, changed, presentAddress: isCustomerAddress(sqlite, paper.customerId, buyer.address), held: buyerIsHeld(sqlite, source, { id, ...paper }) };
}
