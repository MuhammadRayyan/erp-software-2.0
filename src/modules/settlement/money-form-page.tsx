import "server-only";

import type { ReactNode } from "react";
import { MoneyKindSwitch, type MoneyKindChoice } from "@/components/documents/money-kind-switch";
import { MONEY_LISTS, type MoneyFormKind, type MoneyListName } from "@/components/documents/settlement-document-config";
import { PageBackLink } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { PermissionDenied } from "@/components/permission-denied";
import { accountReadOnlyMessage } from "@/core/admin/plans";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { BankTransactionForm } from "@/modules/banking/bank-transaction-form";
import { copiedBankTransactionInput, getBankTransactionFormData, newBankTransactionInput } from "@/modules/banking/bank-transaction-form-data";
import { startingAccount, type MoneyKind } from "@/modules/banking/money-accounts";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { hasRate } from "@/modules/currency/rates";
import { AdvanceRepaymentForm } from "@/modules/payroll/components/advance-repayment-form";
import { advanceRepaymentFormData } from "@/modules/payroll/components/advance-repayment-form-data";
import { SalaryPaymentForm } from "@/modules/payroll/components/salary-payment-form";
import { salaryPaymentFormData } from "@/modules/payroll/components/salary-payment-form-data";
import { ReceiptForm } from "@/modules/receipts/receipt-form";
import { getReceiptFormData } from "@/modules/receipts/receipt-form-data";
import { SupplierPaymentForm } from "@/modules/supplier-payments/supplier-payment-form";
import { getSupplierPaymentFormData } from "@/modules/supplier-payments/supplier-payment-form-data";
import { withMade } from "@/lib/way-back";
import { missingMoneyRight, moneyKinds } from "./money-rights";
import { RefundForm } from "./refund-form";
import { getRefundFormData } from "./refund-form-data";

export type MoneyFormQuery = Partial<Record<
  "made" | "from" | "to" | "invoiceId" | "customerId" | "supplierId" | "statementLineId" | "bankAccountId" | "amount" | "currency" | "rate" | "bankAmount" | "date" | "reference" | "description"
  /** Other money to make a copy of. */
  | "copyOf",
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

type FormOptions = { currencies: { code: string; offered: boolean }[]; minorUnitOf: (code: string) => number };
type OpenInvoice = { currencyCode: string; balanceMinor: number };

/** The amount typed so far, unless it was in another currency. */
const amountIn = (currencyCode: string, query: MoneyFormQuery) => (query.currency && query.currency !== currencyCode ? "" : query.amount ?? "");

/** The rate typed so far, as long as the currency is still the one it was typed for. */
const typedRate = (currencyCode: string, date: string, { baseCurrency, query }: Context) =>
  (currencyCode !== baseCurrency && query.currency === currencyCode && hasRate(query.rate) && /^\d{1,12}(\.\d{1,12})?$/.test(query.rate)
    ? { exchangeRateToBase: query.rate, exchangeRateDate: date, exchangeRateSource: "Typed" as const } : undefined);

/** The fields every receipt, payment and refund starts with. */
function startingValues(context: Context, kind: MoneyKind, options: FormOptions, invoice?: OpenInvoice) {
  const { businessId, userId, baseCurrency, query } = context;
  // A foreign-currency account only settles its own currency, so the form starts in it; else in the one typed so far.
  const typed = options.currencies.find((entry) => entry.offered && entry.code === query.currency)?.code;
  const account = startingAccount(getBusinessDb(businessId, userId).sqlite, kind, { from: query.bankAccountId, currencyCode: invoice?.currencyCode ?? (query.bankAccountId ? undefined : typed) });
  const currencyCode = invoice?.currencyCode ?? account?.currencyCode ?? typed ?? baseCurrency;
  const foreign = currencyCode !== baseCurrency;
  const date = query.date || getBusinessTodayIso();
  return {
    date,
    bankAccountId: account?.ledgerId ?? "",
    // What was typed beside the invoice comes along; else all that is open on it.
    amount: (invoice && !(query.amount && query.currency === currencyCode) ? minorToCurrencyInput(invoice.balanceMinor, options.minorUnitOf(currencyCode)) : amountIn(currencyCode, query)),
    currencyCode,
    exchangeRateToBase: foreign ? "" : "1",
    exchangeRateDate: foreign ? "" : date,
    exchangeRateSource: foreign ? "" as const : "Base" as const,
    ...typedRate(currencyCode, date, context),
    bankAmount: foreign && query.currency === currencyCode ? query.bankAmount ?? "" : "",
    reference: query.reference ?? "",
    description: query.description ?? "",
  };
}

function receipt(context: Context): Loaded {
  const { businessId, userId, baseCurrency, query, choice } = context;
  const { minorUnitOf, ...form } = getReceiptFormData(businessId, userId, baseCurrency, undefined, query);
  const invoice = form.invoices.find((entry) => entry.id === query.invoiceId);
  const initial = { ...startingValues(context, "receipt", { ...form, minorUnitOf }, invoice), customerId: invoice?.customerId ?? query.customerId ?? "", invoiceId: invoice?.id ?? "" };
  return {
    form: <ReceiptForm businessId={businessId} {...form} choice={choice} initial={initial} statementLineId={query.statementLineId} />,
    invoice: invoice && { number: invoice.invoiceNumber, href: `/b/${businessId}/sales/invoices/${invoice.id}` },
  };
}

function payment(context: Context): Loaded {
  const { businessId, userId, baseCurrency, query, choice } = context;
  const { minorUnitOf, ...form } = getSupplierPaymentFormData(businessId, userId, baseCurrency, undefined, query);
  const invoice = form.invoices.find((entry) => entry.id === query.invoiceId);
  const initial = { ...startingValues(context, "supplier_payment", { ...form, minorUnitOf }, invoice), supplierId: invoice?.supplierId ?? query.supplierId ?? "", purchaseInvoiceId: invoice?.id ?? "" };
  return {
    form: <SupplierPaymentForm businessId={businessId} {...form} choice={choice} initial={initial} statementLineId={query.statementLineId} />,
    invoice: invoice && { number: invoice.name, href: `/b/${businessId}/purchases/invoices/${invoice.id}` },
  };
}

const refund = (side: "customer" | "supplier") => (context: Context): Loaded => {
  const { businessId, userId, baseCurrency, query, choice } = context;
  const { minorUnitOf, ...form } = getRefundFormData(businessId, userId, side, baseCurrency);
  return { form: <RefundForm businessId={businessId} side={side} {...form} choice={choice} initial={{ ...startingValues(context, `${side}_refund`, { ...form, minorUnitOf }), partyId: "", lines: [] }} statementLineId={query.statementLineId} /> };
};

const other = (type: "money_in" | "money_out") => (context: Context): Loaded => {
  const { businessId, userId, baseCurrency, query, bank, choice, listHref } = context;
  const form = getBankTransactionFormData(businessId, userId);
  const copy = query.copyOf ? copiedBankTransactionInput(businessId, userId, form, query.copyOf, type) : null;
  if (copy) return { form: <BankTransactionForm businessId={businessId} currency={baseCurrency} {...form} initial={copy} cancelHref={listHref} /> };
  const currency = form.bankAccounts.find((account) => account.id === bank?.id)?.currencyCode ?? baseCurrency;
  const initial = newBankTransactionInput(businessId, userId, form, { ...query, amount: amountIn(currency, query), type, bankAccountId: bank?.id });
  Object.assign(initial, typedRate(currency, initial.date, context));
  return { form: <BankTransactionForm businessId={businessId} currency={baseCurrency} {...form} initial={initial} choice={choice} cancelHref={listHref} /> };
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
    bankAccountId: startingAccount(getBusinessDb(businessId, userId).sqlite, "advance_repayment", { from: bank?.id, currencyCode: form.currency })?.id ?? "",
    amount: amountIn(form.currency, query),
    reference: query.reference ?? "",
  };
  return { form: <AdvanceRepaymentForm businessId={businessId} {...form} initial={initial} choice={choice} cancelHref={listHref} statementLineId={query.statementLineId} /> };
}

/**
 * The form of each kind of new receipt or payment. Adding a kind is one entry
 * here and its place in `money-rights.ts` (and, for a new sort of document,
 * its line in `MONEY_KINDS` or `MONEY_FORM_KINDS`); it loads only when it is
 * chosen.
 */
const FORMS: Record<MoneyListName, { label: string; param: "from" | "to"; kinds: Record<MoneyFormKind, (context: Context) => Loaded> }> = {
  receipts: { label: "Received from", param: "from", kinds: { customer: receipt, supplier: refund("supplier"), employee: advances, other: other("money_in") } },
  payments: { label: "Paid to", param: "to", kinds: { supplier: payment, customer: refund("customer"), employee: salaries, other: other("money_out") } },
};

/** The page of a new receipt or payment, for whichever kind the address names. */
export async function MoneyFormPage({ list, params, searchParams }: {
  list: MoneyListName;
  params: Promise<{ businessId: string }>;
  searchParams: Promise<MoneyFormQuery>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user, access } = await requireModule(businessId, "payments");
  const config = MONEY_LISTS[list];
  const { label, param, kinds } = FORMS[list];
  const { offered, allowed } = moneyKinds(businessId, user.id, access, list);
  const asked = offered.find((kind) => kind.value === query[param]);
  const shown = offered.filter((entry) => !entry.missing || entry.greyed);
  // What most money is comes first. Where that takes a right the person hasn't, nothing is chosen for them.
  const kind = asked ? allowed.find((entry) => entry === asked) : shown[0]?.greyed ? undefined : allowed[0];
  if (asked ? !kind : !allowed.length) {
    return <PermissionDenied {...missingMoneyRight(businessId, user.id, asked ? [asked] : offered)} returnHref={`/b/${businessId}/overview`} readOnlyMessage={access.readOnly ? accountReadOnlyMessage(access.account) : undefined} />;
  }

  const bank = query.bankAccountId
    ? getBusinessDb(businessId, user.id).sqlite.prepare("SELECT id, ledger_account_id FROM bank_accounts WHERE ? IN (id, ledger_account_id)").get(query.bankAccountId) as Context["bank"]
    : undefined;
  const listHref = `/b/${businessId}${config.basePath}`;
  const choice: MoneyKindChoice | undefined = shown.length > 1 ? {
    label, param, value: kind?.value ?? null, options: shown.map((entry) => ({ value: entry.value, label: entry.label, disabled: entry.greyed })),
    hint: shown.some((entry) => entry.greyed) ? "Needs the right to post" : undefined,
  } : undefined;
  const { form, invoice }: Loaded = !kind ? { form: choice && <MoneyKindSwitch choice={choice} /> } : kinds[kind.value]({
    businessId,
    userId: user.id,
    baseCurrency: access.business.currency,
    query,
    bank,
    choice,
    listHref,
  });

  return (
    <div className="page-container">
      <PageBackLink businessId={businessId} href={invoice?.href ?? listHref}>{invoice?.number ?? `${config.numberHeader}s`}</PageBackLink>
      <PageHeader title={`Record ${config.noun}`} />
      {/* The other kind is another form, with what was typed carried over in the address. */}
      <div key={kind?.value ?? "none"}>{form}</div>
    </div>
  );
}
