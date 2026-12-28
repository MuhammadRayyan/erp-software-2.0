import { MoneyListPage } from "@/modules/settlement/money-list-page";

export const metadata = { title: "Payments" };
export const dynamic = "force-dynamic";

export default function PaymentsPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <MoneyListPage list="payments" params={params} searchParams={searchParams} />;
}
