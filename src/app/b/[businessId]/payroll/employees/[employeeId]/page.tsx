import { notFound } from "next/navigation";
import { HandCoins, Pencil } from "lucide-react";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { NoticeToast } from "@/components/notice-toast";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { TabNav } from "@/components/ui/tab-indicator";
import { addDaysIso } from "@/core/dates";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { formatCustomFieldValue } from "@/modules/custom-fields/custom-field-display";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { EMPLOYEE_DOCUMENT_LABELS, PAY_METHOD_LABELS } from "@/modules/payroll/payroll-input";
import { periodLabel } from "@/modules/payroll/payroll-periods";
import { listEmployeeAdvances } from "@/modules/payroll/services/advance-service";
import { EXPIRY_NOTICE_DAYS, getEmployee, getEmployeeFigures, listEmployeeDocuments, type EmployeeRecord } from "@/modules/payroll/services/employee-service";
import { listEmployeePayslips } from "@/modules/payroll/services/payslip-service";
import { listEmployeePayments } from "@/modules/payroll/services/salary-payment-service";
import { DocumentNumberLink, PartyDetailsCard, PartyDocumentList, PartyFigures } from "@/modules/shared/party-page";

export const metadata = { title: "Employee" };

const TABS = { overview: "Overview", payslips: "Payslips", payments: "Payments", advances: "Advances", files: "Attachments" } as const;
type Tab = keyof typeof TABS;

export default async function EmployeePage({ params, searchParams }: {
  params: Promise<{ businessId: string; employeeId: string }>;
  searchParams: Promise<{ notice?: string; tab?: string }>;
}) {
  const { businessId, employeeId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "payroll");
  const employee = getEmployee(businessId, user.id, employeeId);
  if (!employee) notFound();
  const currency = access.business.currency;
  const base = `/b/${businessId}/payroll`;
  const pageHref = `${base}/employees/${employeeId}`;
  const figures = getEmployeeFigures(businessId, user.id, employeeId);
  const [files] = attachmentsTab(businessId, user.id, access, "employee", employeeId);
  const tabs = (Object.keys(TABS) as Tab[]).filter((key) => key !== "files" || files);
  const tab: Tab = tabs.find((key) => key === query.tab) ?? "overview";
  const tabHref = (key: Tab) => (key === "overview" ? pageHref : `${pageHref}?tab=${key}`);
  const money = (minor: number) => formatMoney(minor, currency);

  return (
    <div className="page-container">
      <NoticeToast message={query.notice} />
      <Breadcrumbs businessId={businessId} items={[{ label: "Employees", href: `${base}/employees` }, { label: employee.name }]} />
      <PageHeader
        title={employee.name}
        badges={!employee.isActive && <Badge tone="neutral">Inactive</Badge>}
        description={[employee.code, employee.designation, employee.departmentName].filter(Boolean).join(" · ") || undefined}
      >
        <Button press permission="create" asChild variant="secondary"><Link href={`${base}/advances/new?employeeId=${employeeId}`}><HandCoins className="size-4" /> Give advance</Link></Button>
        <Button press permission="edit" asChild variant="secondary"><Link href={`${pageHref}/edit`}><Pencil className="size-4" /> Edit</Link></Button>
      </PageHeader>
      <PartyFigures
        label="Employee figures"
        figures={[
          { label: "Monthly salary", value: money(employee.monthlySalaryMinor) },
          { label: "Salary due", value: money(figures.salaryDueMinor), href: tabHref("payslips") },
          { label: "Advances to deduct", value: money(figures.advanceBalanceMinor), href: tabHref("advances") },
          { label: "Gratuity to date", value: figures.gratuity ? money(figures.gratuity.gratuityMinor) : "—", href: `${base}/eosb-calculator?employeeId=${employeeId}` },
        ]}
      />
      <TabNav className="mb-5" ariaLabel="Employee sections" active={tab} items={tabs.map((key) => ({ key, label: key === "files" ? files.label : TABS[key], href: tabHref(key) }))} />

      {tab === "overview" && <Overview businessId={businessId} userId={user.id} employee={employee} currency={currency} />}
      {tab === "payslips" && (
        <PartyDocumentList
          label="Payslips" rows={listEmployeePayslips(businessId, user.id, employeeId)} emptyText="No payslips" minWidth="min-w-table-lg"
          columns={[
            { header: "Payslip", cell: (row) => <DocumentNumberLink href={`${base}/payslips/${row.id}`}>{row.payslipNumber}</DocumentNumberLink> },
            { header: "Month", cell: (row) => periodLabel(row.period) },
            { header: "Gross", align: "right", cell: (row) => money(row.grossAmountMinor) },
            { header: "Deductions", align: "right", cell: (row) => (row.deductionsMinor ? `-${money(row.deductionsMinor)}` : "—") },
            { header: "Net pay", align: "right", cell: (row) => money(row.netAmountMinor) },
            { header: "Paid", align: "right", cell: (row) => (row.documentStatus === "posted" ? money(row.paidMinor) : "—") },
            { header: "Status", cell: (row) => <StatusBadge status={row.payStatus} /> },
          ]}
        />
      )}
      {tab === "payments" && (
        <PartyDocumentList
          label="Payments" rows={listEmployeePayments(businessId, user.id, employeeId)} emptyText="No payments"
          columns={[
            { header: "Payment", cell: (row) => <DocumentNumberLink href={`${base}/payments/${row.id}`}>{row.paymentNumber}</DocumentNumberLink> },
            { header: "Date", cell: (row) => formatDate(row.date) },
            { header: "For", cell: (row) => <Link href={`${base}/payslips/${row.payslipId}`} className="text-primary hover:underline">{periodLabel(row.period)}</Link> },
            { header: "Paid from", cell: (row) => <span className="text-muted-foreground">{row.accountName}</span> },
            { header: "Amount", align: "right", cell: (row) => money(row.amountMinor) },
          ]}
        />
      )}
      {tab === "advances" && (
        <PartyDocumentList
          label="Advances" rows={listEmployeeAdvances(businessId, user.id, employeeId)} emptyText="No advances" minWidth="min-w-table-lg"
          columns={[
            { header: "Advance", cell: (row) => <DocumentNumberLink href={`${base}/advances/${row.id}`}>{row.advanceNumber}</DocumentNumberLink> },
            { header: "Date", cell: (row) => formatDate(row.date) },
            { header: "Amount", align: "right", cell: (row) => money(row.amountMinor) },
            { header: "Each month", align: "right", cell: (row) => (row.monthlyDeductionMinor ? money(row.monthlyDeductionMinor) : "All at once") },
            { header: "Taken back", align: "right", cell: (row) => money(row.deductedMinor + row.repaidMinor) },
            { header: "Left", align: "right", cell: (row) => money(row.balanceMinor) },
            { header: "Status", cell: (row) => <StatusBadge status={row.status === "posted" ? (row.balanceMinor > 0 ? "open" : "settled") : row.status} /> },
          ]}
        />
      )}
      {tab === "files" && files?.content}
    </div>
  );
}

function Overview({ businessId, userId, employee, currency }: { businessId: string; userId: string; employee: EmployeeRecord; currency: string }) {
  const definitions = listCustomFieldDefinitions(businessId, userId, "employee");
  const values = definitions.length ? getCustomFieldValuesForEntities(businessId, userId, "employee", [employee.id]).get(employee.id) ?? {} : {};
  const documents = listEmployeeDocuments(businessId, userId, employee.id);
  const today = getBusinessTodayIso();
  const soon = addDaysIso(today, EXPIRY_NOTICE_DAYS);
  const number = (value: string | null) => value && <span className="tabular">{value}</span>;
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
      <div className="space-y-5">
        <PartyDetailsCard
          title="Details"
          details={[
            { label: "Employee ID", value: number(employee.code) },
            { label: "Department", value: employee.departmentName },
            { label: "Designation", value: employee.designation },
            { label: "Nationality", value: employee.nationality },
            { label: "Joining date", value: employee.joiningDate && formatDate(employee.joiningDate) },
            ...(employee.leavingDate ? [{ label: "Leaving date", value: formatDate(employee.leavingDate) }] : []),
            { label: "Phone", value: employee.phone },
            { label: "Email", value: employee.email },
            ...(employee.address ? [{ label: "Address", value: employee.address, wide: true }] : []),
            ...(employee.notes ? [{ label: "Notes", value: employee.notes, wide: true }] : []),
          ]}
        />
        {documents.length > 0 && (
          <section aria-label="Documents" className="rounded-lg border border-border bg-surface-raised p-5">
            <h2 className="text-base font-semibold">Documents</h2>
            <ul className="mt-3 divide-y divide-border text-sm">
              {documents.map((row) => (
                <li key={row.id} className="flex items-center gap-4 py-2">
                  <span className="w-36 shrink-0">{EMPLOYEE_DOCUMENT_LABELS[row.type] ?? row.type}</span>
                  <span className="tabular min-w-0 flex-1 truncate text-muted-foreground">{row.number || "—"}</span>
                  {row.expiryDate && (
                    <Badge tone={row.expiryDate < today ? "danger" : row.expiryDate <= soon ? "warning" : "neutral"}>
                      {row.expiryDate < today ? "Expired" : "Expires"} {formatDate(row.expiryDate)}
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {definitions.length > 0 && (
          <PartyDetailsCard title="Custom fields" details={definitions.map((definition) => ({ label: definition.name, value: formatCustomFieldValue(definition.fieldType, values[definition.id]) }))} />
        )}
      </div>
      <section aria-label="Monthly salary" className="rounded-lg border border-border bg-surface-raised p-5">
        <h2 className="text-base font-semibold">Monthly salary</h2>
        {employee.payItems.length > 0 ? (
          <dl className="mt-3 divide-y divide-border text-sm">
            {employee.payItems.map((item) => (
              <div key={item.itemId} className="flex justify-between gap-4 py-2">
                <dt className="text-muted-foreground">{item.name}</dt>
                <dd className="money">{item.type === "deduction" ? "-" : ""}{formatMoney(item.amountMinor, currency)}</dd>
              </div>
            ))}
            <div className="flex justify-between gap-4 py-2 font-semibold">
              <dt>Total</dt>
              <dd className="money">{formatMoney(employee.payItems.reduce((sum, item) => sum + (item.type === "deduction" ? -item.amountMinor : item.amountMinor), 0), currency)}</dd>
            </div>
          </dl>
        ) : <p className="mt-3 text-sm text-muted-foreground">No salary set</p>}
        <dl className="mt-4 grid gap-3 border-t border-border pt-4 text-sm">
          <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Paid by</dt><dd>{PAY_METHOD_LABELS[employee.payMethod]}</dd></div>
          {employee.payMethod !== "cash" && <div className="flex justify-between gap-4"><dt className="text-muted-foreground">IBAN</dt><dd className="tabular break-all text-right">{employee.iban || "—"}</dd></div>}
          {employee.payMethod === "wps" && (
            <>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Bank routing code</dt><dd className="tabular">{employee.bankRoutingCode || "—"}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">MOHRE person ID</dt><dd className="tabular">{employee.molPersonId || "—"}</dd></div>
            </>
          )}
        </dl>
      </section>
    </div>
  );
}
