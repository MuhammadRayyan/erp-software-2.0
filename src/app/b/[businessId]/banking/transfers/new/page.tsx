import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { BankTransferForm } from "@/modules/banking/bank-transfer-form";
import type { BankTransferInput } from "@/modules/banking/bank-transfer-input";
import { bankTransferToInput, getBankTransfer } from "@/modules/banking/bank-transfer-service";
import { getBusinessTodayIso } from "@/core/format";

export default async function NewBankTransferPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ fromAccountId?: string; copyOf?: string }> }) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "banking");
  const accounts = listBankAccounts(businessId, user.id, false);
  const offered = (id: string) => (accounts.some((account) => account.id === id) ? id : "");
  const source = offered(query.fromAccountId ?? "") || (accounts[0]?.id ?? "");
  const original = query.copyOf ? getBankTransfer(businessId, user.id, query.copyOf) : null;
  const copy = original && bankTransferToInput(original, { copy: true });
  const initial: BankTransferInput = copy
    ? { ...copy, fromBankAccountId: offered(copy.fromBankAccountId), toBankAccountId: offered(copy.toBankAccountId) }
    : { fromBankAccountId: source, toBankAccountId: accounts.find((account) => account.id !== source)?.id ?? "", date: getBusinessTodayIso(), amount: "0.00", toAmount: "", reference: "", description: "" };
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Accounts", href: `/b/${businessId}/banking/accounts` }, { label: "New transfer" }]} />
      <PageHeader title="New transfer" />
      {accounts.length >= 2 ? (
        <BankTransferForm businessId={businessId} accounts={accounts.map((account) => ({ id: account.id, name: account.name, currency_code: account.currency_code }))} initial={initial} />
      ) : (
        <div className="rounded-lg border border-warning/30 bg-warning/10 p-5">
          <h2 className="font-semibold">Two accounts are required</h2>
          <p className="mt-1 text-sm text-muted-foreground">Create another active bank or cash account before posting a transfer.</p>
        </div>
      )}
    </div>
  );
}
