import { BANK_AND_CASH } from "@/modules/banking/words";
import { transferName } from "@/modules/documents/record-names";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import { PageHeader } from "@/components/page-header";
import { requirePermission } from "@/core/permissions/require-module";
import { getBusinessDb } from "@/core/db/business";
import { BankTransferForm } from "@/modules/banking/bank-transfer-form";
import { cashInHand } from "@/modules/banking/cash-in-hand";
import { moneyAccounts } from "@/modules/banking/money-accounts";
import { bankTransferEditLock, bankTransferToInput, getBankTransfer } from "@/modules/banking/bank-transfer-service";

export default async function EditBankTransferPage({ params }: { params: Promise<{ businessId: string; transferId: string }> }) {
  const { businessId, transferId } = await params;
  const { user, access } = await requirePermission(businessId, "banking", "edit");
  const record = getBankTransfer(businessId, user.id, transferId);
  if (!record || record.transfer.document_status !== "posted") notFound();
  const initial = bankTransferToInput(record);
  // It keeps an account made inactive since.
  const accounts = moneyAccounts(getBusinessDb(businessId, user.id).sqlite, initial.fromBankAccountId, initial.toBankAccountId);
  const name = transferName(String(record.transfer.from_account_name), String(record.transfer.to_account_name));
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: BANK_AND_CASH, href: `/b/${businessId}/banking/accounts` }, { label: name, href: `/b/${businessId}/banking/transfers/${transferId}` }, { label: "Edit" }]} />
      <PageHeader title="Edit transfer" />
      <BankMatchNote businessId={businessId} userId={user.id} type="bank_transfer" id={transferId} />
      <BankTransferForm businessId={businessId} transferId={transferId} editLock={bankTransferEditLock(businessId, user.id, transferId)} currency={access.business.currency} accounts={accounts} cash={cashInHand(businessId, user.id)} initial={initial} />
    </div>
  );
}
