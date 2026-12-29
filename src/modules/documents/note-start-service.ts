import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getExpenseAccountOptions, getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { getActiveTaxCodes } from "@/modules/accounting/services/tax-code-service";
import { PURCHASE_NOTES, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { noteStart, type NoteLineStart, type NoteStart } from "@/modules/documents/engine/note-rest";
import { carriedHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { listProjectOptions } from "@/modules/projects/project-service";
import { postedSupplyEmirate } from "@/modules/tax/tax-entry-service";

type Named = { id: string; name: string };
/** What the form of a new credit or debit note takes from the invoice it is for: all that is left of it. */
export type NoteFormStart = Omit<NoteStart, "lines" | "known" | "complete"> & {
  lines: (Omit<NoteLineStart, "accountId"> & { [account: string]: unknown })[];
  knownAmounts: NoteStart["known"];
  /** The note's own fields that the invoice has under the same name. */
  customFields: Record<string, string>;
  projectId: string;
  reference: string;
  supplyEmirate: string;
  /** What the lines use, also when it was made inactive since: the fields show it by name. */
  accounts: Named[];
  taxCodes: (Named & { rateBasisPoints: number; vatCategory: string | null })[];
  projects: (Named & { code: string; customerId: string | null })[];
};

/** Null when the invoice isn't posted, or nothing is left of it. */
export function noteFormStart(businessId: string, userId: string, side: "sales" | "purchases", invoiceId: string | undefined): NoteFormStart | null {
  if (!invoiceId) return null;
  const { sqlite } = getBusinessDb(businessId, userId);
  const sales = side === "sales";
  const notes = sales ? SALES_NOTES : PURCHASE_NOTES;
  // The reference of a credit note is the customer's PO number, as on the invoice (the e-invoice sends it as such); a debit note's is the number of the supplier's credit note, which nobody knows yet.
  const header = sqlite.prepare(`SELECT i.project_id AS projectId, ${sales ? "i.reference, i.supply_emirate" : "NULL AS reference, NULL"} AS supplyEmirate,
      i.total_minor - COALESCE((SELECT SUM(n.total_minor) FROM ${notes.notes} n WHERE n.${notes.invoiceColumn} = i.id AND n.document_status = 'posted'), 0) AS left
    FROM ${notes.order.invoices} i WHERE i.id = ? AND i.document_status = 'posted'`).get(invoiceId) as { projectId: string | null; reference: string | null; supplyEmirate: string | null; left: number } | undefined;
  if (!header || header.left <= 0) return null;
  const { lines, known, amountsIncludeTax, documentDiscountType, documentDiscountValue } = noteStart(sqlite, notes, invoiceId);
  const accountIds = lines.map((line) => line.accountId).filter(Boolean);
  const taxCodeIds = lines.map((line) => line.taxCodeId);
  const accounts = (sales ? getSalesAccountOptions : getExpenseAccountOptions)(businessId, userId, accountIds);
  const projectIds = [header.projectId, ...lines.map((line) => line.projectId)].filter((id): id is string => Boolean(id));
  return {
    amountsIncludeTax,
    documentDiscountType,
    documentDiscountValue,
    customFields: carriedHeaderFields(businessId, userId, sales ? "sales-credit-note" : "debit-note", [{ documentType: sales ? "sales-invoice" : "purchase-invoice", documentId: invoiceId }]),
    lines: carryLineFields(businessId, userId, sales ? "sales_credit_note_line" : "debit_note_line", lines).map(({ accountId, ...line }) => ({ ...line, [sales ? "salesAccountId" : "expenseAccountId"]: accountId })),
    knownAmounts: known,
    projectId: header.projectId ?? "",
    reference: header.reference ?? "",
    supplyEmirate: sales ? header.supplyEmirate ?? postedSupplyEmirate(sqlite, "sales_invoice", invoiceId) ?? "" : "",
    accounts: accounts.filter((account) => accountIds.includes(account.id)).map(({ id, name }) => ({ id, name })),
    taxCodes: getActiveTaxCodes(businessId, userId, taxCodeIds).filter((code) => taxCodeIds.includes(code.id)).map(({ id, name, rateBasisPoints, vatCategory }) => ({ id, name, rateBasisPoints, vatCategory })),
    projects: projectIds.length ? listProjectOptions(businessId, userId, projectIds).filter((project) => projectIds.includes(project.id)).map((project) => ({ id: project.id, code: project.code, name: project.name, customerId: project.customer_id })) : [],
  };
}
