import { eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { salesInvoices } from "@/core/db/business-schema";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { copyCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { copyDocumentTemplate } from "@/modules/document-templates/template-service";
import { hasDeliveriesMadeFrom, logDeliveries, moveDeliveriesToInvoice, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { noteVoidBlock, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { sourceLockReason } from "@/modules/documents/source-mutability";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { cancelInvoiceWithCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { assertVatSourceUnlocked, assertVoidInSameVatPeriod } from "@/modules/tax/tax-lock-service";
import { allocatedForInvoice, duplicateInvoice, voidInvoice } from "./invoice-service";

/**
 * Re-issue: a posted invoice the customer could not accept (e.g. rejected on
 * their procurement portal, which then refuses the same number) is cancelled
 * and a draft copy with a new number takes its place.
 *
 * The original is voided when it can be; when voiding is not allowed (filed
 * VAT period, locked period, reported e-invoice, delivery notes made from it)
 * it is cancelled with a full credit note instead, which is the correction
 * those cases require. Its delivery notes go to the copy.
 */
export type ReissuePlan =
  | { method: "void" }
  | { method: "credit_note"; why: string }
  | { method: "blocked"; why: string };

type Db = ReturnType<typeof getBusinessDb>;

function failureMessage(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function planFor(context: Db, invoice: typeof salesInvoices.$inferSelect): ReissuePlan {
  if (invoice.documentStatus !== "posted") return { method: "blocked", why: "Only a posted invoice can be re-issued." };
  const replacement = replacementOf(context, invoice.id);
  if (replacement) return { method: "blocked", why: `This invoice was already re-issued as ${replacement.invoiceNumber}.` };
  const noteBlock = noteVoidBlock(context.sqlite, SALES_NOTES, invoice);
  if (noteBlock) return { method: "blocked", why: noteBlock };
  if (allocatedForInvoice(context.sqlite, invoice.id) > 0) {
    return { method: "blocked", why: "This invoice has receipts or credit notes against it. Remove them first, or correct it with a credit note." };
  }
  // A queued e-invoice has not been sent yet: cancelling the submission lets the invoice be voided
  // instead of being sent and then credited (the customer would receive both). While the account's
  // e-invoicing module is off nothing is being sent, and voiding takes it off the queue itself.
  const eInvoiceStatus = (context.sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").get(invoice.id) as { status: string } | undefined)?.status;
  if (eInvoiceStatus === "Queued" && eInvoicingAllowedForAccount(context.business.id)) {
    return { method: "blocked", why: "This invoice's e-invoice is queued for sending. Cancel the submission in E-invoicing first, then re-issue it." };
  }
  const voidBlocker = voidBlockerOf(context, invoice);
  if (!voidBlocker) return { method: "void" };
  const today = getBusinessTodayIso();
  const creditBlocker = failureMessage(() => assertDateNotLocked(context.sqlite, today, "Sales credit note"));
  if (creditBlocker) return { method: "blocked", why: creditBlocker };
  return { method: "credit_note", why: voidBlocker };
}

/** Why voidInvoice would refuse this invoice (besides payments and credit notes against it), or null. */
function voidBlockerOf(context: Db, invoice: typeof salesInvoices.$inferSelect): string | null {
  return (
    (hasDeliveriesMadeFrom(context.sqlite, SALES_FULFILMENT, invoice.id) ? "It has delivery notes." : null) ??
    sourceLockReason(context.sqlite, "sales_invoice", invoice.id, "void", context.business.id) ??
    failureMessage(() => assertDateNotLocked(context.sqlite, invoice.invoiceDate, "Sales invoice void")) ??
    failureMessage(() => assertDateNotLocked(context.sqlite, getBusinessTodayIso(), "Sales invoice void")) ??
    failureMessage(() => assertVatSourceUnlocked(context.sqlite, "sales_invoice", invoice.id, invoice.taxDate)) ??
    failureMessage(() => assertVoidInSameVatPeriod(context.sqlite, "sales_invoice", invoice.id, invoice.taxDate, getBusinessTodayIso()))
  );
}

/** Whether the invoice page can offer Void: posted, nothing paid or credited against it, and nothing that voidInvoice refuses. */
export function canVoidInvoice(businessId: string, userId: string, invoiceId: string): boolean {
  const context = getBusinessDb(businessId, userId);
  const invoice = loadInvoice(context, invoiceId);
  return invoice.documentStatus === "posted"
    && noteVoidBlock(context.sqlite, SALES_NOTES, invoice) === null
    && allocatedForInvoice(context.sqlite, invoice.id) === 0
    && voidBlockerOf(context, invoice) === null;
}

function replacementOf(context: Db, invoiceId: string) {
  return context.sqlite
    .prepare("SELECT id, invoice_number AS invoiceNumber, document_status AS documentStatus FROM sales_invoices WHERE replaces_invoice_id = ? AND document_status != 'void' ORDER BY created_at DESC LIMIT 1")
    .get(invoiceId) as { id: string; invoiceNumber: string; documentStatus: string } | undefined;
}

function loadInvoice(context: Db, invoiceId: string) {
  const invoice = context.db.select().from(salesInvoices).where(eq(salesInvoices.id, invoiceId)).get();
  if (!invoice) throw new Error("Invoice not found.");
  return invoice;
}

/** How Re-issue would cancel this invoice, for the confirmation dialog. */
export function getReissuePlan(businessId: string, userId: string, invoiceId: string): ReissuePlan {
  const context = getBusinessDb(businessId, userId);
  return planFor(context, loadInvoice(context, invoiceId));
}

/**
 * Cancels the invoice (void, else full credit note) and creates its draft
 * replacement in one transaction: if any step fails nothing changes.
 */
export function reissueInvoice(businessId: string, userId: string, invoiceId: string, reason: string) {
  assertMutationPermission(businessId, userId, "sales", "create");
  const trimmedReason = reason.trim();
  if (!trimmedReason) throw new Error("Enter why the invoice is re-issued.");
  const context = getBusinessDb(businessId, userId);
  const invoice = loadInvoice(context, invoiceId);
  const plan = planFor(context, invoice);
  if (plan.method === "blocked") throw new Error(plan.why);
  assertMutationPermission(businessId, userId, "sales", plan.method === "void" ? "delete" : "post");

  let newInvoiceId = "";
  let creditNoteId: string | null = null;
  let moved: Delivery[] = [];
  context.sqlite.transaction(() => {
    if (plan.method === "void") {
      voidInvoice(businessId, userId, invoiceId, { reason: trimmedReason, keepDeliveries: true });
    } else {
      creditNoteId = cancelInvoiceWithCreditNote(businessId, userId, invoiceId, { reason: trimmedReason });
    }
    // The replacement takes the original's place on its order, line for line
    // (a credit-noted original stops counting once it has a live replacement).
    // A cancelled order takes no invoice, so only the quote link carries over then.
    const orderStatus = invoice.salesOrderId
      ? (context.sqlite.prepare("SELECT document_status FROM sales_orders WHERE id = ?").get(invoice.salesOrderId) as { document_status: string } | undefined)?.document_status
      : undefined;
    const orderLinkable = orderStatus === "active" || orderStatus === "completed";
    newInvoiceId = duplicateInvoice(businessId, userId, invoiceId, {
      links: { salesOrderId: orderLinkable ? invoice.salesOrderId ?? "" : "", quoteId: invoice.quoteId ?? "" },
      replacesInvoiceId: invoiceId,
    });
    moved = moveDeliveriesToInvoice(context.sqlite, SALES_FULFILMENT, invoiceId, newInvoiceId);
    copyCustomFieldValuesInTransaction(context.sqlite, "sales_invoice", invoiceId, newInvoiceId);
    copyDocumentTemplate(businessId, userId, "sales-invoice", invoiceId, newInvoiceId);
  }).immediate();

  recordActivity(businessId, {
    userId,
    action: "reissued",
    entityType: "sales_invoice",
    entityId: invoiceId,
    entityNumber: invoice.invoiceNumber,
    summary: `Re-issued sales invoice ${invoice.invoiceNumber} (${trimmedReason})`,
    details: { method: plan.method, newInvoiceId, creditNoteId },
  });
  if (moved.length) {
    const copyNumber = loadInvoice(context, newInvoiceId).invoiceNumber;
    logDeliveries(businessId, userId, SALES_FULFILMENT, moved, (note) => `Moved ${note} from sales invoice ${invoice.invoiceNumber} to its re-issue ${copyNumber}`, { salesInvoiceId: newInvoiceId });
  }
  return { newInvoiceId, method: plan.method, creditNoteId };
}

/** The invoice this one replaces and the invoice that replaced it, for the view page. */
export function getInvoiceReissueLinks(businessId: string, userId: string, invoiceId: string) {
  const context = getBusinessDb(businessId, userId);
  const invoice = loadInvoice(context, invoiceId);
  const replaces = invoice.replacesInvoiceId
    ? (context.sqlite
        .prepare("SELECT id, invoice_number AS invoiceNumber, void_reason AS voidReason FROM sales_invoices WHERE id = ?")
        .get(invoice.replacesInvoiceId) as { id: string; invoiceNumber: string; voidReason: string | null } | undefined) ?? null
    : null;
  return { replaces, replacedBy: replacementOf(context, invoiceId) ?? null, voidReason: invoice.voidReason ?? null };
}
