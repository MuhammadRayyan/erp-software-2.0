import "server-only";

import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import type { MoneyKindChoice } from "@/components/documents/money-kind-switch";
import { MONEY_FORM_KINDS, MONEY_LISTS, type MoneyFormKind, type MoneyListName } from "@/components/documents/settlement-document-config";
import { PageHeader } from "@/components/page-header";
import { PermissionDenied } from "@/components/permission-denied";
import Link from "@/components/ui/link";
import { accountReadOnlyMessage } from "@/core/admin/plans";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { hasActionPermission, type BusinessAccess, type ModuleKey } from "@/core/permissions/permissions";
import { requireModule } from "@/core/permissions/require-module";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { BankTransactionForm } from "@/modules/banking/bank-transaction-form";
import { getBankTransactionFormData, newBankTransactionInput } from "@/modules/banking/bank-transaction-form-data";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { AdvanceRepaymentForm } from "@/modules/payroll/components/advance-repayment-form";
import { advanceRepaymentFormData } from "@/modules/payroll/components/advance-repayment-form-data";
import { SalaryPaymentForm } from "@/modules/payroll/components/salary-payment-form";
import { salaryPaymentFormData } from "@/modules/payroll/components/salary-payment-form-data";
import { ReceiptForm } from "@/modules/receipts/receipt-form";
import { getReceiptFormData } from "@/modules/receipts/receipt-form-data";
import { SupplierPaymentForm } from "@/modules/supplier-payments/supplier-payment-form";
import { getSupplierPaymentFormData } from "@/modules/supplier-payments/supplier-payment-form-data";
import { RefundForm } from "./refund-form";
import { getRefundFormData } from "./refund-form-data";

export type MoneyFormQuery = Partial<Record<
  "from" | "to" | "invoiceId" | "customerId" | "supplierId" | "statementLineId" | "bankAccountId" | "amount" | "currency" | "date" | "reference" | "description",
  string
>>;
type Context = {
  businessId: string;
  userId: string;
  baseCurrency: string;
  query: MoneyFormQuery;
  /** The bank account the address names, by either of its ids: the ledger account's for receipts and payments, its own for other money. */
  bank?: { id: string; ledger_account_id: string };
  /** The row of kinds, for the form to show first. */
  choice?: MoneyKindChoice;
  listHref: string;
};
/** A form, and the invoice it was opened from. */
type Loaded = { form: ReactNode; invoice?: { number: string; href: string } };

type FormOptions = { bankAccounts: { id: string; currencyCode?: string | null }[]; currencies: { code: string }[]; minorUnitOf: (code: string) => number };
type OpenInvoice = { currencyCode: string; balanceMinor: number };

/** The amount typed so far, unless it was in another currency. */
const amountIn = (currencyCode: string, query: MoneyFormQuery) => (query.currency && query.currency !== currencyCode ? "" : query.amount ?? "");

/** The fields every receipt, payment and refund starts with. */
function startingValues({ baseCurrency, query, bank }: Context, options: FormOptions, invoice?: OpenInvoice) {
  const account = options.bankAccounts.find((entry) => entry.id === bank?.ledger_account_id);
  // A foreign-currency account only settles its own currency, so the form starts in it; else in the one typed so far.
  const typed = options.currencies.find((entry) => entry.code === query.currency)?.code;
  const currencyCode = invoice?.currencyCode ?? account?.currencyCode ?? typed ?? baseCurrency;
  const foreign = currencyCode !== baseCurrency;
  const date = query.date || getBusinessTodayIso();
  return {
    date,
    bankAccountId: account?.id ?? options.bankAccounts[0]?.id ?? "",
    amount: invoice ? minorToCurrencyInput(invoice.balanceMinor, options.minorUnitOf(currencyCode)) : amountIn(currencyCode, query),
    currencyCode,
    exchangeRateToBase: foreign ? "" : "1",
    exchangeRateDate: foreign ? "" : date,
    exchangeRateSource: foreign ? "" as const : "Base" as const,
    reference: query.reference ?? "",
    description: query.description ?? "",
  };
}

function receipt(context: Context): Loaded {
  const { businessId, userId, baseCurrency, query, choice } = context;
  const { minorUnitOf, ...form } = getReceiptFormData(businessId, userId, baseCurrency);
  const invoice = form.invoices.find((entry) => entry.id === query.invoiceId);
  const initial = { ...startingValues(context, { ...form, minorUnitOf }, invoice), customerId: invoice?.customerId ?? query.customerId ?? "", invoiceId: invoice?.id ?? "" };
  return {
    form: <ReceiptForm businessId={businessId} {...form} choice={choice} initial={initial} statementLineId={query.statementLineId} />,
    invoice: invoice && { number: invoice.invoiceNumber, href: `/b/${businessId}/sales/invoices/${invoice.id}` },
  };
}

function payment(context: Context): Loaded {
  const { businessId, userId, baseCurrency, query, choice } = context;
  const { minorUnitOf, ...form } = getSupplierPaymentFormData(businessId, userId, baseCurrency);
  const invoice = form.invoices.find((entry) => entry.id === query.invoiceId);
  const initial = { ...startingValues(context, { ...form, minorUnitOf }, invoice), supplierId: invoice?.supplierId ?? query.supplierId ?? "", purchaseInvoiceId: invoice?.id ?? "" };
  return {
    form: <SupplierPaymentForm businessId={businessId} {...form} choice={choice} initial={initial} statementLineId={query.statementLineId} />,
    invoice: invoice && { number: invoice.internalNumber, href: `/b/${businessId}/purchases/invoices/${invoice.id}` },
  };
}

const refund = (side: "customer" | "supplier") => (context: Context): Loaded => {
  const { businessId, userId, baseCurrency, query, choice } = context;
  const { minorUnitOf, ...form } = getRefundFormData(businessId, userId, side, baseCurrency);
  return { form: <RefundForm businessId={businessId} side={side} {...form} choice={choice} initial={{ ...startingValues(context, { ...form, minorUnitOf }), partyId: "", lines: [] }} statementLineId={query.statementLineId} /> };
};

const other = (type: "money_in" | "money_out") => (context: Context): Loaded => {
  const { businessId, userId, baseCurrency, query, bank, choice, listHref } = context;
  const form = getBankTransactionFormData(businessId, userId);
  const currency = form.bankAccounts.find((account) => account.id === bank?.id)?.currency_code ?? baseCurrency;
  const initial = newBankTransactionInput(businessId, userId, form, { ...query, amount: amountIn(currency, query), type, bankAccountId: bank?.id, blankLine: true });
  return { form: <BankTransactionForm businessId={businessId} currency={baseCurrency} {...form} initial={initial} other={{ choice, cancelHref: listHref }} /> };
};

/** What employees are owed: their unpaid payslips, saved as a salary payment. */
function salaries({ businessId, userId, query, bank, choice, listHref }: Context): Loaded {
  const { form } = salaryPaymentFormData(businessId, userId, { date: validIsoDate(query.date), bankAccountId: bank?.id, reference: query.reference, untouched: true })!;
  return { form: <SalaryPaymentForm {...form} other={{ choice, cancelHref: listHref, statementLineId: query.statementLineId }} /> };
}

/** What employees pay back: their open advances. */
function advances({ businessId, userId, query, bank, choice, listHref }: Context): Loaded {
  const form = advanceRepaymentFormData(businessId, userId);
  const initial = {
    date: validIsoDate(query.date) ?? getBusinessTodayIso(),
    bankAccountId: (form.bankAccounts.find((account) => account.id === bank?.id) ?? form.bankAccounts[0])?.id ?? "",
    amount: amountIn(form.currency, query),
    reference: query.reference ?? "",
  };
  return { form: <AdvanceRepaymentForm businessId={businessId} {...form} initial={initial} choice={choice} cancelHref={listHref} statementLineId={query.statementLineId} /> };
}

/**
 * What a new receipt or payment can be, in the order the kinds are offered.
 * Adding a kind is one entry here (and, for a new sort of document, its line
 * in `MONEY_KINDS` or `MONEY_FORM_KINDS`); it loads only when it is chosen.
 */
const FORMS: Record<MoneyListName, { label: string; param: "from" | "to"; kinds: Partial<Record<MoneyFormKind, (context: Context) => Loaded>> }> = {
  receipts: { label: "Received from", param: "from", kinds: { customer: receipt, supplier: refund("supplier"), employee: advances, other: other("money_in") } },
  payments: { label: "Paid to", param: "to", kinds: { supplier: payment, customer: refund("customer"), employee: salaries, other: other("money_out") } },
};

/** Receipts, payments and refunds are posted as they are saved, or sent for approval; other money and salaries can be kept as a draft. */
function mayRecord(businessId: string, userId: string, access: BusinessAccess, list: MoneyListName, { value, module }: { value: MoneyFormKind; module: ModuleKey }) {
  const may = (action: "create" | "post") => hasActionPermission(businessId, userId, module, action);
  // Payroll has no approval queue: salaries can be kept as a draft, a repayment is posted by whoever may post it alone.
  if (value === "employee") return list === "payments" ? may("create") : may("post") && approvalLimit(businessId, userId, "receipt") !== 0;
  return may("create") && (value === "other" || access.requiresApproval || may("post"));
}

/** The page of a new receipt or payment, for whichever kind the address names. */
export async function MoneyFormPage({ list, params, searchParams }: {
  list: MoneyListName;
  params: Promise<{ businessId: string }>;
  searchParams: Promise<MoneyFormQuery>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "payments");
  const config = MONEY_LISTS[list];
  const { label, param, kinds } = FORMS[list];
  const offered = (Object.keys(kinds) as MoneyFormKind[]).map((value) => MONEY_FORM_KINDS.find((kind) => kind.value === value)!);
  const allowed = offered.filter((kind) => mayRecord(businessId, user.id, access, list, kind));
  const asked = offered.find((kind) => kind.value === query[param]);
  const kind = asked ? allowed.find((entry) => entry === asked) : allowed[0];
  if (!kind) {
    return <PermissionDenied module={asked?.module ?? "payments"} action="create" returnHref={`/b/${businessId}/overview`} returnLabel="Return to overview" readOnlyMessage={access.readOnly ? accountReadOnlyMessage(access.account) : undefined} />;
  }

  const bank = query.bankAccountId
    ? getBusinessDb(businessId, user.id).sqlite.prepare("SELECT id, ledger_account_id FROM bank_accounts WHERE ? IN (id, ledger_account_id)").get(query.bankAccountId) as Context["bank"]
    : undefined;
  const listHref = `/b/${businessId}${config.basePath}`;
  const { form, invoice } = kinds[kind.value]!({
    businessId,
    userId: user.id,
    baseCurrency: access.business.currency,
    query,
    bank,
    choice: allowed.length > 1 ? { label, param, value: kind.value, options: allowed.map((entry) => ({ value: entry.value, label: entry.label })) } : undefined,
    listHref,
  });

  return (
    <div className="page-container">
      <Link href={invoice?.href ?? listHref} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> {invoice?.number ?? `${config.numberHeader}s`}
      </Link>
      <PageHeader title={`Record ${config.noun}`} />
      {/* The other kind is another form, with what was typed carried over in the address. */}
      <div key={kind.value}>{form}</div>
    </div>
  );
}
