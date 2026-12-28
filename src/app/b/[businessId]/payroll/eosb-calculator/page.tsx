import { redirect } from "next/navigation";

/** The calculator became each person's page under End of service. */
export default async function EosbCalculatorPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ employeeId?: string | string[] }> }) {
  const { businessId } = await params;
  const { employeeId } = await searchParams;
  redirect(`/b/${businessId}/payroll/end-of-service${typeof employeeId === "string" && employeeId ? `/${encodeURIComponent(employeeId)}` : ""}`);
}
