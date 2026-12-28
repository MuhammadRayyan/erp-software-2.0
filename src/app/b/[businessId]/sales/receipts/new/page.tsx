import { MoneyFormPage, type MoneyFormQuery } from "@/modules/settlement/money-form-page";

export default function NewReceiptPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<MoneyFormQuery>;
}) {
  return <MoneyFormPage list="receipts" params={params} searchParams={searchParams} />;
}
