import { redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { otherMoneyHref } from "@/modules/banking/statement-line-links";
import { getStatementLine } from "@/modules/banking/statement-service";

/** The old address of this form: money in and out is recorded under Receipts and Payments. */
export default async function NewBankTransactionPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ accountId?: string; statementLineId?: string; type?: string }>;
}) {
  const { businessId } = await params;
  const { accountId, statementLineId, type } = await searchParams;
  const { user } = await requireModule(businessId, "banking");
  const line = statementLineId ? getStatementLine(businessId, user.id, statementLineId) : undefined;
  redirect(otherMoneyHref(businessId, (line ? line.amount_minor > 0 : type === "money_in") ? "money_in" : "money_out", { bankAccountId: accountId, statementLineId: line?.id }));
}
