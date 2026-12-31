import { otherMoneyName } from "@/modules/documents/record-names";
import { requireUser } from "@/core/auth/session";
import { scopeOfOtherMoney } from "@/modules/banking/other-money-rights";
import { recordVersion } from "@/modules/shared/record-version";
import { MONEY_LISTS } from "@/components/documents/settlement-document-config";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { BankTransactionForm } from "@/modules/banking/bank-transaction-form";
import { getBankTransactionFormData, offeredInput } from "@/modules/banking/bank-transaction-form-data";
import { bankTransactionEditLock, bankTransactionToInput, getBankTransaction } from "@/modules/banking/bank-transaction-service";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function EditBankTransactionPage({ params }: { params: Promise<{ businessId: string; transactionId: string }> }) {
  const { businessId, transactionId } = await params;
  const { user, access } = await requireModule(businessId, scopeOfOtherMoney(businessId, (await requireUser()).id, transactionId));
  const record = getBankTransaction(businessId, user.id, transactionId);
  if (!record || record.transaction.document_status === "void") notFound();
  const posted = record.transaction.document_status === "posted";
  const form = getBankTransactionFormData(businessId, user.id, posted ? record : undefined);
  const input = bankTransactionToInput(record);
  const editLock = bankTransactionEditLock(businessId, user.id, record.transaction);
  const list = MONEY_LISTS[record.transaction.type === "money_in" ? "receipts" : "payments"];
  const name = otherMoneyName({ type: record.transaction.type, description: record.transaction.description, contactName: record.transaction.contact_name });
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: `${list.numberHeader}s`, href: `/b/${businessId}${list.basePath}` }, { label: name, href: `/b/${businessId}/banking/transactions/${transactionId}` }, { label: "Edit" }]} />
      <PageHeader title={`Edit ${list.noun}`} />
      <BankMatchNote businessId={businessId} userId={user.id} type="bank_transaction" id={transactionId} />
      <BankTransactionForm businessId={businessId} transactionId={transactionId} cancelHref={`/b/${businessId}/banking/transactions/${transactionId}`} posted={posted} editLock={editLock} currency={access.business.currency} {...form} initial={{ ...(posted ? input : offeredInput(input, form)), version: recordVersion(businessId, user.id, "bank_transactions", transactionId) }} />
    </div>
  );
}
