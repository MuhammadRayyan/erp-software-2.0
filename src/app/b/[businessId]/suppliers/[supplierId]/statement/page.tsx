import { redirect } from "next/navigation";

/** The statement is now the Statement tab of the supplier page; old links keep their period. */
export default async function SupplierStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; supplierId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId, supplierId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (key === "tab" || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
  }
  query.set("tab", "statement");
  redirect(`/b/${businessId}/suppliers/${supplierId}?${query.toString()}`);
}
