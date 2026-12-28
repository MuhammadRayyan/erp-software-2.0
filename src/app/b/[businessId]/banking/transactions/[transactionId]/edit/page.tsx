import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { BankTransactionForm } from "@/modules/banking/bank-transaction-form";
import { getBankTransactionFormData } from "@/modules/banking/bank-transaction-form-data";
import { bankTransactionToInput, getBankTransaction } from "@/modules/banking/bank-transaction-service";
import { Breadcrumbs } from "@/components/breadcrumbs";

export default async function EditBankTransactionPage({ params }: { params: Promise<{ businessId: string; transactionId: string }> }) {
  const { businessId, transactionId } = await params;
  const { user, access } = await requireModule(businessId, "banking");
  const record = getBankTransaction(businessId, user.id, transactionId);
  if (!record || record.transaction.document_status !== "draft") notFound();
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Accounts", href: `/b/${businessId}/banking/accounts` }, { label: String(record.transaction.transaction_number), href: `/b/${businessId}/banking/transactions/${transactionId}` }, { label: "Edit" }]} />
      <PageHeader title="Edit bank transaction" />
      <BankTransactionForm businessId={businessId} transactionId={transactionId} currency={access.business.currency} {...getBankTransactionFormData(businessId, user.id)} initial={bankTransactionToInput(record)} />
    </div>
  );
}
