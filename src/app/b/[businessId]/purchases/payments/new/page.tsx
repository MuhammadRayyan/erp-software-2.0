import { MoneyFormPage, type MoneyFormQuery } from "@/modules/settlement/money-form-page";

export default function NewPaymentPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<MoneyFormQuery>;
}) {
  return <MoneyFormPage list="payments" params={params} searchParams={searchParams} />;
}
