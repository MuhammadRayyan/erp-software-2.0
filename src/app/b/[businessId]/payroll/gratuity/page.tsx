import { redirect } from "next/navigation";

/** Gratuity accruals became the "Set aside" tab of End of service. */
export default async function GratuityPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ month?: string | string[] }> }) {
  const { businessId } = await params;
  const { month } = await searchParams;
  redirect(`/b/${businessId}/payroll/end-of-service?${new URLSearchParams({ tab: "set-aside", ...(typeof month === "string" ? { month } : {}) })}`);
}
