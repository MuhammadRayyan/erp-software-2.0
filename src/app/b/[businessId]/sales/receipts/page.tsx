import { MoneyListPage } from "@/modules/settlement/money-list-page";

export const metadata = { title: "Receipts" };
export const dynamic = "force-dynamic";

export default function ReceiptsPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <MoneyListPage list="receipts" params={params} searchParams={searchParams} />;
}
