import type { EditAnswers, EditQuestion } from "@/modules/documents/edit-question";
import type { VoidDayType } from "@/modules/history/void-day-types";
import type { ComponentType } from "react";
import {
  Ban, CheckCircle2, CircleDollarSign, Copy, Download, FileClock, FileEdit, GitBranch, History, Mail,
  PackageCheck, ReceiptText, RotateCcw, Send, ShoppingCart, ThumbsDown, Trash2, Truck, Undo2 } from "lucide-react";
import type { ActionKey, PermissionScope } from "@/core/permissions/module-access";
import { CAME_BACK, CORRECTED_COPY, MARK_AS_COMPLETED, NO_LONGER_COUNTS, VOID } from "@/lib/undo-words";
import { deleteDraftBankTransactionAction, postDraftBankTransactionAction } from "@/modules/banking/actions";
import { deletePostedDocumentAction } from "@/modules/history/actions";
import { DELETE_POSTED_TEXT, type DeletableType } from "@/modules/history/deletable";
import { convertTo } from "@/modules/documents/document-words";
import { deleteDraftReceiptAction, submitOrPostDraftReceiptAction } from "@/modules/receipts/actions";
import { deleteDraftRefundAction, submitOrPostDraftRefundAction } from "@/modules/settlement/refund-actions";
import { deleteDraftSupplierPaymentAction, submitOrPostDraftSupplierPaymentAction } from "@/modules/supplier-payments/actions";
import { deleteDebitNoteAction, postDraftDebitNoteAction, voidDebitNoteAction } from "@/modules/debit-notes/actions";
import { deleteDeliveryNoteAction, postDeliveryNoteAction, voidDeliveryNoteAction } from "@/modules/inventory/delivery-note-actions";
import { deleteGoodsReceiptAction, postGoodsReceiptAction, voidGoodsReceiptAction } from "@/modules/inventory/goods-receipt-actions";
import { deleteStockAdjustmentAction, postStockAdjustmentAction, voidStockAdjustmentAction } from "@/modules/inventory/stock-adjustment-actions";
import { deletePurchaseInvoiceAction, duplicatePurchaseInvoiceAction, postPurchaseInvoiceAction } from "@/modules/purchase-invoices/actions";
import {
  cancelPurchaseOrderAction, closePurchaseOrderAction, createPurchaseOrderRevisionAction, deletePurchaseOrderAction, duplicatePurchaseOrderAction,
  issuePurchaseOrderAction, makePurchaseOrderRevisionCurrentAction, reopenPurchaseOrderAction,
} from "@/modules/purchase-orders/actions";
import { cancelPurchaseProformaAction, deletePurchaseProformaAction, duplicatePurchaseProformaAction, issuePurchaseProformaAction, reopenPurchaseProformaAction } from "@/modules/purchase-proformas/actions";
import {
  cancelPurchaseQuoteAction, closePurchaseQuoteAction, createPurchaseQuoteRevisionAction, declinePurchaseQuoteAction,
  deletePurchaseQuoteAction, duplicatePurchaseQuoteAction, issuePurchaseQuoteAction, makePurchaseQuoteRevisionCurrentAction, reopenPurchaseQuoteAction,
} from "@/modules/purchase-quotes/actions";
import { deleteCreditNoteAction, postDraftCreditNoteAction, voidCreditNoteAction } from "@/modules/sales-credit-notes/actions";
import { deleteInvoiceAction, duplicateInvoiceAction, postInvoiceAction } from "@/modules/sales-invoices/actions";
import {
  cancelSalesOrderAction, closeSalesOrderAction, createSalesOrderRevisionAction, deleteSalesOrderAction, duplicateSalesOrderAction,
  issueSalesOrderAction, makeSalesOrderRevisionCurrentAction, reopenSalesOrderAction,
} from "@/modules/sales-orders/actions";
import { cancelSalesProformaAction, deleteSalesProformaAction, duplicateSalesProformaAction, issueSalesProformaAction, reopenSalesProformaAction } from "@/modules/sales-proformas/actions";
import {
  cancelSalesQuoteAction, closeSalesQuoteAction, createSalesQuoteRevisionAction, declineSalesQuoteAction,
  deleteSalesQuoteAction, duplicateSalesQuoteAction, issueSalesQuoteAction, makeSalesQuoteRevisionCurrentAction, reopenSalesQuoteAction,
} from "@/modules/sales-quotes/actions";

/**
 * What can be done with a document: one list for each kind and status, which
 * its page and the menu of its row in the list both go by, with the words,
 * the right it takes and what it runs. It looks at the status alone, so a list
 * loads nothing for it; a page that knows more (an order is made from the
 * quote) leaves out what the server would refuse. The server checks each step
 * itself, whoever offers it.
 */
export type DocumentKind =
  | "sales-quote" | "sales-order" | "sales-proforma" | "sales-invoice" | "sales-credit-note" | "delivery-note"
  | "purchase-quote" | "price-request" | "purchase-order" | "purchase-proforma" | "purchase-invoice" | "debit-note" | "goods-receipt" | "stock-adjustment"
  | "sales-receipt" | "supplier-payment" | "customer-refund" | "supplier-refund" | "money-in" | "money-out";

/** What is made from a document (`convertTo`), in the order it is offered. */
export const CONVERSIONS = ["order", "invoice", "proforma", "deliver"] as const;

/** In the order they stand in a menu: Edit and what sends the paper out, what is made from it, what ends it. */
const ORDER = [
  ["edit", "issue", "pay", "email", "pdf"],
  ["order", "invoice", "proforma", "deliver", "revise", "credit", "duplicate"],
  ["accept", "complete", "decline", "current", "reopen", "correctedCopy", "cancelInvoice", "cancel", "void", "cameBack", "deleteDraft", "delete"],
] as const;
export type StepName = (typeof ORDER)[number][number];
export const STEP_GROUPS: readonly (readonly StepName[])[] = ORDER;

export type StepDay = { type: VoidDayType; /** It is gone for good on its own day. */ deletes?: boolean; cameBack?: boolean };
/** `said`: what else happened, after the step's own message; `done`: instead of it. */
export type StepAnswer = { error?: string; /** Nothing is done yet: this has to be answered first. */ question?: EditQuestion; said?: string; done?: string; made?: { number: string; href: string }; status?: string; documentStatus?: string; [key: string]: unknown };
export type Step = {
  label: string;
  icon: ComponentType<{ className?: string }>;
  permission: ActionKey | ActionKey[];
  /** When it isn't the document's own module that has to allow it. */
  module?: PermissionScope;
  /** Asked first, with this text. */
  asks?: { description: string; tone?: "primary" | "danger"; /** The button, when it isn't the label. */ confirm?: string; /** Its window shows the day it leaves the books. */ day?: StepDay };
  run?: (businessId: string, id: string, submit: boolean, day?: string, answers?: EditAnswers) => Promise<StepAnswer | undefined>;
  success?: string;
  /** Opens a page instead: a form that comes back here on Cancel. */
  form?: (id: string) => string;
  /** After running: the document that was made. */
  opens?: (answer: StepAnswer) => string | undefined;
  /** Goes to an approver where approvals are on and this person can't do it alone. */
  approvable?: boolean;
};

type Steps = Partial<Record<StepName, Step>>;
type Kind = { /** The document it prints as, when that is not its own name. */ paper?: DocumentKind; path: string; module: PermissionScope; steps: Steps; offers: Record<string, readonly StepName[]> };

const edit: Step = { label: "Edit", icon: FileEdit, permission: "edit" };
const email: Step = { label: "Email", icon: Mail, permission: "export" };
const pdf: Step = { label: "Download PDF", icon: Download, permission: "export" };
const issue = (label: string, success: string, run: Step["run"], extra: Partial<Step> = {}): Step => ({ label, success, run, icon: Send, permission: "approve", ...extra });
const post = (noun: string, run: Step["run"], extra: Partial<Step> = {}): Step => ({ label: `Post ${noun}`, success: `${capital(noun)} posted`, run, icon: CheckCircle2, permission: "post", ...extra });
const duplicate = (run: Step["run"]): Step => ({ label: "Duplicate", icon: Copy, permission: "create", run });
const revise = (run: Step["run"], path: string, key: string): Step => ({ label: "New revision", icon: GitBranch, permission: "create", run, success: "New revision created", opens: (answer) => (answer[key] ? `${path}/${String(answer[key])}/edit` : undefined) });
const current = (run: Step["run"]): Step => ({ label: "Make current", icon: History, permission: ["edit", "approve"], run, success: "This version is current now" });
const reopen = (noun: string, run: Step["run"]): Step => ({ label: "Reopen", icon: RotateCcw, permission: "edit", run, success: `${capital(noun)} reopened` });
const decline = (noun: string, run: Step["run"]): Step => ({ label: "Decline", icon: ThumbsDown, permission: "edit", run, success: `${capital(noun)} declined` });
const accept = (noun: string, run: Step["run"]): Step => ({ label: "Accept quote", icon: CheckCircle2, permission: "edit", run, success: `${capital(noun)} accepted` });
const complete = (noun: string, stays: string, run: Step["run"]): Step => ({ label: MARK_AS_COMPLETED, icon: CheckCircle2, permission: "edit", run, success: `${capital(noun)} completed`, asks: { description: `Nothing more is expected on this order. ${stays} stay.`, tone: "primary" } });
const cancel = (label: string, noun: string, run: Step["run"]): Step => ({ label, icon: Ban, permission: "delete", run, success: `${capital(noun)} cancelled`, asks: { description: NO_LONGER_COUNTS } });
const takeBack = (noun: string, type: VoidDayType, action: (businessId: string, id: string, day?: string) => Promise<StepAnswer>, description = NO_LONGER_COUNTS): Step => ({ label: `${VOID} ${noun}`, icon: Ban, permission: "delete", run: (businessId, id, _submit, day) => action(businessId, id, day), success: `${capital(noun)} cancelled`, asks: { description, day: { type } } });
const deleteDraft = (noun: string, run: Step["run"]): Step => ({ label: "Delete draft", icon: Trash2, permission: "delete", run, success: `Draft ${noun} deleted`, asks: { description: "This permanently removes the draft." } });
const remove = (noun: string, run: Step["run"], versions = false): Step => ({ label: "Delete", icon: Trash2, permission: "delete", run, success: `Cancelled ${noun} deleted`, asks: { description: `This permanently removes the cancelled ${noun}${versions ? " and its earlier versions" : ""}.` } });
/** Money goes for good, also when it was posted: nobody else holds its number. */
const deletePosted = (noun: string, type: DeletableType): Step => ({ label: "Delete", icon: Trash2, permission: "delete", run: (businessId, id, _submit, day) => deletePostedDocumentAction(businessId, type, id, { day }), success: `${capital(noun)} deleted`, asks: { description: DELETE_POSTED_TEXT, day: { type, deletes: true } } });
/** A bounced payment: it was right on its day, and the bank took it back on another. */
const cameBack = (type: "receipt" | "supplier_payment"): Step => ({ label: CAME_BACK, icon: Undo2, permission: "delete", run: (businessId, id, _submit, day) => deletePostedDocumentAction(businessId, type, id, { day, cameBack: true }), success: "It came back", asks: { description: "What it paid is open again. It stays in the list as cancelled.", tone: "primary", confirm: "Save", day: { type, cameBack: true } } });
const deliver = (key: string): Step => ({ label: convertTo("delivery note"), icon: Truck, permission: "create", module: "delivery-notes", form: (id) => `/sales/delivery-notes/new?${key}=${id}` });
const receive = (key: string): Step => ({ label: convertTo("goods receipt"), icon: PackageCheck, permission: "create", module: "goods-receipts", form: (id) => `/purchases/goods-receipts/new?${key}=${id}` });
const proforma = (key: string): Step => ({ label: convertTo("pro forma"), icon: FileClock, permission: "create", form: (id) => `/sales/proformas/new?${key}=${id}` });
const supplierProforma = (key: string): Step => ({ label: convertTo("supplier pro forma"), icon: FileClock, permission: "create", form: (id) => `/purchases/proformas/new?${key}=${id}` });
const order = (path: string): Step => ({ label: convertTo("order"), icon: ShoppingCart, permission: "create", form: (id) => `/${path}/orders/new?quoteId=${id}` });
/** `key`: how the form is told what it is made from. */
const salesInvoice = (key: string): Step => ({ label: convertTo("invoice"), icon: ReceiptText, permission: "create", module: "sales", form: (id) => `/sales/invoices/new?${key}=${id}` });
const purchaseInvoice = (key: string): Step => ({ label: convertTo("purchase invoice"), icon: ReceiptText, permission: "create", module: "purchases", form: (id) => `/purchases/invoices/new?${key}=${id}` });
/** Opens its window (components/documents/cancel-invoice-dialog.tsx), which says what happens. */
const cancelInvoice: Step = { label: VOID, icon: Ban, permission: "view" };
/** What is left to make of one its notes cancel in full: the same window, with the copy only. */
const correctedCopy: Step = { label: CORRECTED_COPY, icon: Copy, permission: "create" };
const credit = (label: string, path: string): Step => ({ label, icon: ReceiptText, permission: "create", form: (id) => `/${path}/new?invoiceId=${id}` });
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const quoteOffers = (more: readonly StepName[]) => ({
  draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"],
  sent: ["edit", "email", "pdf", "order", ...more, "deliver", "proforma", "revise", "duplicate", "accept", "decline", "cancel"],
  accepted: ["edit", "email", "pdf", "order", ...more, "deliver", "proforma", "revise", "duplicate", "reopen"],
  rejected: ["email", "pdf", "revise", "duplicate", "reopen"],
  superseded: ["email", "pdf", "duplicate", "current"],
  cancelled: ["pdf", "duplicate", "reopen", "delete"],
} satisfies Record<string, readonly StepName[]>);
const orderOffers = (open: string, done: string) => ({
  draft: ["edit", "issue", "pdf", "proforma", "duplicate", "deleteDraft"],
  pending_approval: ["pdf", "proforma", "duplicate"],
  [open]: ["edit", "email", "pdf", "invoice", "deliver", "proforma", "revise", "duplicate", "complete", "cancel"],
  [done]: ["edit", "email", "pdf", "invoice", "deliver", "proforma", "revise", "duplicate", "reopen"],
  superseded: ["email", "pdf", "duplicate", "current"],
  cancelled: ["pdf", "duplicate", "reopen", "delete"],
} satisfies Record<string, readonly StepName[]>);
const purchaseQuoteSteps: Steps = {
  edit, pdf,
  order: order("purchases"),
  deliver: receive("quoteId"), proforma: supplierProforma("quoteId"),
  revise: revise(createPurchaseQuoteRevisionAction, "/purchases/quotes", "quoteId"), duplicate: duplicate(duplicatePurchaseQuoteAction),
  accept: accept("purchase quote", closePurchaseQuoteAction), decline: decline("purchase quote", declinePurchaseQuoteAction), current: current(makePurchaseQuoteRevisionCurrentAction),
  reopen: reopen("purchase quote", reopenPurchaseQuoteAction), cancel: cancel("Cancel quote", "purchase quote", cancelPurchaseQuoteAction),
  deleteDraft: deleteDraft("purchase quote", deletePurchaseQuoteAction), delete: remove("purchase quote", deletePurchaseQuoteAction, true),
};
const PROFORMA_OFFERS = {
  draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"],
  sent: ["edit", "email", "pdf", "invoice", "duplicate", "cancel"],
  cancelled: ["pdf", "duplicate", "reopen", "delete"],
} satisfies Record<string, readonly StepName[]>;
const NOTE_OFFERS = { draft: ["edit", "issue", "pdf", "deleteDraft"], posted: ["edit", "email", "pdf", "void"], void: ["pdf"] } satisfies Record<string, readonly StepName[]>;
const MONEY_OFFERS = { draft: ["edit", "issue", "pdf", "deleteDraft"], posted: ["edit", "email", "pdf", "cameBack", "delete"], void: ["pdf", "delete"] } satisfies Record<string, readonly StepName[]>;
const REFUND_OFFERS = { ...MONEY_OFFERS, posted: ["edit", "email", "pdf", "delete"] } satisfies Record<string, readonly StepName[]>;
/** Other money can be copied, also when it is void: its form opens filled in. */
const OTHER_MONEY_OFFERS = { draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"], posted: ["edit", "pdf", "duplicate", "delete"], void: ["pdf", "duplicate"] } satisfies Record<string, readonly StepName[]>;
const otherMoney = (noun: string, copy: string): Kind => ({
  path: "/banking/transactions", module: "banking", offers: OTHER_MONEY_OFFERS,
  steps: {
    edit, pdf, issue: post(noun, postDraftBankTransactionAction), duplicate: { label: "Duplicate", icon: Copy, permission: "create", form: (id) => `${copy}&copyOf=${id}` },
    deleteDraft: deleteDraft(noun, deleteDraftBankTransactionAction), delete: deletePosted(noun, "bank_transaction"),
  },
});
const stockOffers = (more: readonly StepName[]) => ({ draft: ["edit", "issue", ...more.filter((name) => name === "pdf"), "deleteDraft"], posted: ["edit", ...more, "invoice", "void"], void: more.filter((name) => name === "pdf") } satisfies Record<string, readonly StepName[]>);

export const DOCUMENT_STEPS: Record<DocumentKind, Kind> = {
  "sales-quote": {
    path: "/sales/quotes", module: "sales", offers: quoteOffers(["invoice"]),
    steps: {
      edit, email, pdf,
      issue: issue("Issue quote", "Sales quote issued", issueSalesQuoteAction),
      order: order("sales"), invoice: salesInvoice("quoteId"), deliver: deliver("quoteId"), proforma: proforma("quoteId"),
      revise: revise(createSalesQuoteRevisionAction, "/sales/quotes", "quoteId"), duplicate: duplicate(duplicateSalesQuoteAction),
      accept: accept("sales quote", closeSalesQuoteAction), decline: decline("sales quote", declineSalesQuoteAction), current: current(makeSalesQuoteRevisionCurrentAction),
      reopen: reopen("sales quote", reopenSalesQuoteAction), cancel: cancel("Cancel quote", "sales quote", cancelSalesQuoteAction),
      deleteDraft: deleteDraft("sales quote", deleteSalesQuoteAction), delete: remove("sales quote", deleteSalesQuoteAction, true),
    },
  },
  /** The offer a supplier made: his paper, so it is recorded and never sent. */
  "purchase-quote": {
    path: "/purchases/quotes", module: "purchases",
    offers: {
      draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"],
      sent: ["edit", "pdf", "order", "deliver", "proforma", "duplicate", "accept", "decline", "cancel"],
      accepted: ["edit", "pdf", "order", "deliver", "proforma", "duplicate", "reopen"],
      rejected: ["pdf", "duplicate", "reopen"],
      superseded: ["pdf", "duplicate", "current"],
      cancelled: ["pdf", "duplicate", "reopen", "delete"],
    },
    steps: { ...purchaseQuoteSteps, issue: issue("Record quote", "Purchase quote recorded", issuePurchaseQuoteAction) },
  },
  /** A purchase quote without prices (price-request.ts): it goes out, and nothing is made from it before he answers. */
  "price-request": {
    paper: "purchase-quote", path: "/purchases/quotes", module: "purchases",
    offers: {
      draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"],
      sent: ["edit", "email", "pdf", "revise", "duplicate", "decline", "cancel"],
      accepted: ["edit", "email", "pdf", "duplicate", "reopen"],
      rejected: ["pdf", "duplicate", "reopen"],
      superseded: ["pdf", "duplicate", "current"],
      cancelled: ["pdf", "duplicate", "reopen", "delete"],
    },
    steps: { ...purchaseQuoteSteps, email, issue: issue("Issue request", "Request for prices issued", issuePurchaseQuoteAction) },
  },
  "sales-order": {
    path: "/sales/orders", module: "sales", offers: orderOffers("active", "completed"),
    steps: {
      edit, email, pdf,
      issue: issue("Issue order", "Sales order issued", issueSalesOrderAction, { icon: CheckCircle2 }),
      invoice: salesInvoice("orderId"), deliver: deliver("orderId"), proforma: proforma("orderId"),
      revise: revise(createSalesOrderRevisionAction, "/sales/orders", "orderId"), duplicate: duplicate(duplicateSalesOrderAction),
      complete: complete("sales order", "Invoices already made", closeSalesOrderAction), current: current(makeSalesOrderRevisionCurrentAction),
      reopen: reopen("sales order", reopenSalesOrderAction), cancel: cancel("Cancel order", "sales order", cancelSalesOrderAction),
      deleteDraft: deleteDraft("sales order", deleteSalesOrderAction), delete: remove("sales order", deleteSalesOrderAction, true),
    },
  },
  "purchase-order": {
    path: "/purchases/orders", module: "purchases", offers: orderOffers("issued", "closed"),
    steps: {
      edit, email, pdf,
      issue: issue("Issue order", "Purchase order issued", (businessId, id, submit) => issuePurchaseOrderAction(businessId, id, submit ? "submit_approval" : "issue"), { approvable: true }),
      invoice: purchaseInvoice("orderId"), deliver: receive("orderId"), proforma: supplierProforma("orderId"),
      revise: revise(createPurchaseOrderRevisionAction, "/purchases/orders", "orderId"), duplicate: duplicate(duplicatePurchaseOrderAction),
      complete: complete("purchase order", "Purchase invoices and goods received", closePurchaseOrderAction), current: current(makePurchaseOrderRevisionCurrentAction),
      reopen: reopen("purchase order", reopenPurchaseOrderAction), cancel: cancel("Cancel order", "purchase order", cancelPurchaseOrderAction),
      deleteDraft: deleteDraft("purchase order", deletePurchaseOrderAction), delete: remove("purchase order", deletePurchaseOrderAction, true),
    },
  },
  "sales-proforma": {
    path: "/sales/proformas", module: "sales", offers: PROFORMA_OFFERS,
    steps: {
      edit, email, pdf,
      issue: issue("Issue pro forma", "Pro forma invoice issued", issueSalesProformaAction),
      invoice: salesInvoice("proformaId"), duplicate: duplicate(duplicateSalesProformaAction),
      reopen: reopen("pro forma invoice", reopenSalesProformaAction), cancel: cancel("Cancel pro forma", "pro forma invoice", cancelSalesProformaAction),
      deleteDraft: deleteDraft("pro forma invoice", deleteSalesProformaAction), delete: remove("pro forma invoice", deleteSalesProformaAction),
    },
  },
  "purchase-proforma": {
    path: "/purchases/proformas", module: "purchases", offers: { ...PROFORMA_OFFERS, sent: ["edit", "pdf", "invoice", "duplicate", "cancel"] },
    steps: {
      edit, pdf,
      issue: issue("Record pro forma", "Supplier pro forma recorded", issuePurchaseProformaAction),
      invoice: purchaseInvoice("proformaId"), duplicate: duplicate(duplicatePurchaseProformaAction),
      reopen: reopen("supplier pro forma", reopenPurchaseProformaAction), cancel: cancel("Cancel pro forma", "supplier pro forma", cancelPurchaseProformaAction),
      deleteDraft: deleteDraft("supplier pro forma", deletePurchaseProformaAction), delete: remove("supplier pro forma", deletePurchaseProformaAction),
    },
  },
  "sales-invoice": {
    path: "/sales/invoices", module: "sales",
    offers: { draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"], pending_approval: ["pdf", "duplicate"], posted: ["edit", "pay", "email", "pdf", "credit", "duplicate", "correctedCopy", "cancelInvoice"], void: ["pdf", "duplicate"] },
    steps: {
      edit, email, pdf, correctedCopy, cancelInvoice, credit: credit("Credit note", "sales/credit-notes"),
      issue: post("invoice", (businessId, id, submit) => postInvoiceAction(businessId, id, submit ? "submit_approval" : "post"), { approvable: true }),
      pay: { label: "Record receipt", icon: CircleDollarSign, permission: "create" },
      duplicate: duplicate(duplicateInvoiceAction), deleteDraft: deleteDraft("invoice", deleteInvoiceAction),
    },
  },
  "purchase-invoice": {
    path: "/purchases/invoices", module: "purchases",
    offers: { draft: ["edit", "issue", "pdf", "duplicate", "deleteDraft"], pending_approval: ["pdf", "duplicate"], posted: ["edit", "pay", "pdf", "credit", "duplicate", "correctedCopy", "cancelInvoice"], void: ["pdf", "duplicate"] },
    steps: {
      edit, pdf, correctedCopy, cancelInvoice, credit: credit("Debit note", "purchases/debit-notes"),
      issue: post("purchase invoice", (businessId, id, submit, _day, answers) => postPurchaseInvoiceAction(businessId, id, submit ? "submit_approval" : "post", answers), { approvable: true }),
      pay: { label: "Record payment", icon: CircleDollarSign, permission: "create" },
      duplicate: duplicate(duplicatePurchaseInvoiceAction), deleteDraft: deleteDraft("purchase invoice", deletePurchaseInvoiceAction),
    },
  },
  "sales-credit-note": {
    path: "/sales/credit-notes", module: "sales", offers: NOTE_OFFERS,
    steps: { edit, email, pdf, issue: post("credit note", postDraftCreditNoteAction), void: takeBack("credit note", "sales_credit_note", voidCreditNoteAction), deleteDraft: deleteDraft("credit note", deleteCreditNoteAction) },
  },
  "debit-note": {
    path: "/purchases/debit-notes", module: "purchases", offers: NOTE_OFFERS,
    steps: { edit, email, pdf, issue: post("debit note", postDraftDebitNoteAction), void: takeBack("debit note", "debit_note", voidDebitNoteAction), deleteDraft: deleteDraft("debit note", deleteDebitNoteAction) },
  },
  "delivery-note": {
    path: "/sales/delivery-notes", module: "delivery-notes", offers: stockOffers(["email", "pdf"]),
    steps: {
      edit, email, pdf,
      issue: post("delivery note", postDeliveryNoteAction),
      invoice: salesInvoice("deliveryId"),
      void: takeBack("delivery note", "delivery_note", voidDeliveryNoteAction, `${NO_LONGER_COUNTS} Stock it moved comes back.`), deleteDraft: deleteDraft("delivery note", deleteDeliveryNoteAction),
    },
  },
  "goods-receipt": {
    path: "/purchases/goods-receipts", module: "goods-receipts", offers: stockOffers(["pdf"]),
    steps: {
      edit, pdf,
      issue: post("goods receipt", postGoodsReceiptAction),
      invoice: purchaseInvoice("receiptId"),
      void: takeBack("goods receipt", "goods_receipt", voidGoodsReceiptAction, `${NO_LONGER_COUNTS} Stock it brought goes out again.`), deleteDraft: deleteDraft("goods receipt", deleteGoodsReceiptAction),
    },
  },
  "sales-receipt": {
    path: "/sales/receipts", module: "sales", offers: MONEY_OFFERS,
    steps: { edit, email, pdf, issue: post("receipt", (businessId, id, submit) => submitOrPostDraftReceiptAction(businessId, id, submit ? "submit_approval" : "post"), { approvable: true }), deleteDraft: deleteDraft("receipt", deleteDraftReceiptAction), cameBack: cameBack("receipt"), delete: deletePosted("receipt", "receipt") },
  },
  "supplier-payment": {
    path: "/purchases/payments", module: "purchases", offers: MONEY_OFFERS,
    steps: { edit, email, pdf, issue: post("payment", (businessId, id, submit) => submitOrPostDraftSupplierPaymentAction(businessId, id, submit ? "submit_approval" : "post"), { approvable: true }), deleteDraft: deleteDraft("payment", deleteDraftSupplierPaymentAction), cameBack: cameBack("supplier_payment"), delete: deletePosted("payment", "supplier_payment") },
  },
  "customer-refund": {
    path: "/sales/refunds", module: "sales", offers: REFUND_OFFERS,
    steps: { edit, email, pdf, issue: post("refund", (businessId, id, submit) => submitOrPostDraftRefundAction(businessId, "customer", id, submit ? "submit_approval" : "post"), { approvable: true }), deleteDraft: deleteDraft("refund", (businessId, id) => deleteDraftRefundAction(businessId, "customer", id)), delete: deletePosted("refund", "customer_refund") },
  },
  "supplier-refund": {
    path: "/purchases/refunds", module: "purchases", offers: REFUND_OFFERS,
    steps: { edit, email, pdf, issue: post("refund", (businessId, id, submit) => submitOrPostDraftRefundAction(businessId, "supplier", id, submit ? "submit_approval" : "post"), { approvable: true }), deleteDraft: deleteDraft("refund", (businessId, id) => deleteDraftRefundAction(businessId, "supplier", id)), delete: deletePosted("refund", "supplier_refund") },
  },
  "money-in": otherMoney("receipt", "/sales/receipts/new?from=other"),
  "money-out": otherMoney("payment", "/purchases/payments/new?to=other"),
  "stock-adjustment": {
    path: "/inventory/adjustments", module: "inventory", offers: { draft: ["edit", "issue", "deleteDraft"], posted: ["edit", "void"], void: [] },
    steps: { edit, issue: post("stock adjustment", postStockAdjustmentAction), void: takeBack("stock adjustment", "stock_adjustment", voidStockAdjustmentAction, `${NO_LONGER_COUNTS} Its stock and its journal are taken back.`), deleteDraft: deleteDraft("stock adjustment", deleteStockAdjustmentAction) },
  },
};

/** What a document of this kind offers in this status. */
export const offersOf = (kind: DocumentKind, status: string): readonly StepName[] => DOCUMENT_STEPS[kind].offers[status] ?? ["pdf"];
