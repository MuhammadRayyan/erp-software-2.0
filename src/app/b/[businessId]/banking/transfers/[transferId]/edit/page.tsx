import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Callout } from "@/components/ui/callout";
import { requirePermission } from "@/core/permissions/require-module";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { BankTransferForm } from "@/modules/banking/bank-transfer-form";
import { bankTransferEditLock, bankTransferToInput, getBankTransfer } from "@/modules/banking/bank-transfer-service";

export const metadata = { title: "Edit transfer" };

export default async function EditBankTransferPage({ params }: { params: Promise<{ businessId: string; transferId: string }> }) {
  const { businessId, transferId } = await params;
  const { user } = await requirePermission(businessId, "banking", "edit");
  const record = getBankTransfer(businessId, user.id, transferId);
  if (!record || record.transfer.document_status !== "posted") notFound();
  const initial = bankTransferToInput(record);
  // It keeps an account made inactive since.
  const accounts = listBankAccounts(businessId, user.id, true)
    .filter((account) => account.is_active || account.id === initial.fromBankAccountId || account.id === initial.toBankAccountId)
    .map((account) => ({ id: account.id, name: account.name, currency_code: account.currency_code }));
  const editLock = bankTransferEditLock(businessId, user.id, transferId);
  const number = String(record.transfer.transfer_number);
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Accounts", href: `/b/${businessId}/banking/accounts` }, { label: number, href: `/b/${businessId}/banking/transfers/${transferId}` }, { label: "Edit" }]} />
      <PageHeader title={`Edit transfer ${number}`} />
      {editLock && <Callout className="mb-5">{editLock}</Callout>}
      <BankTransferForm businessId={businessId} transferId={transferId} accounts={accounts} initial={initial} />
    </div>
  );
}
