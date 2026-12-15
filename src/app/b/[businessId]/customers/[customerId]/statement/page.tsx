import { redirect } from "next/navigation";

/** The statement is now the Statement tab of the customer page; old links keep their period. */
export default async function CustomerStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; customerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId, customerId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (key === "tab" || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
  }
  query.set("tab", "statement");
  redirect(`/b/${businessId}/customers/${customerId}?${query.toString()}`);
}
