import { DetourLink } from "@/components/detour-link";
import { notFound } from "next/navigation";
import { DoorOpen, HandCoins, MoreHorizontal, Pencil, ReceiptText } from "lucide-react";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import Link from "@/components/ui/link";
import { TabNav } from "@/components/ui/tab-indicator";
import { addDaysIso } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { loadDocumentListParams } from "@/lib/list-query-params";
import { attachmentsTab } from "@/modules/attachments/attachments-tab";
import { getBaseCurrency } from "@/modules/currency/currency";
import { formatCustomFieldValue } from "@/modules/custom-fields/custom-field-display";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listDocuments } from "@/modules/documents/lists/document-list-sources";
import { EmployeeLeave } from "@/modules/payroll/components/employee-leave";
import { ChangeSalaryButton, EmployeeSalary } from "@/modules/payroll/components/employee-salary";
import { leaveDays } from "@/modules/payroll/components/money-text";
import { AdvanceList, EmployeePaymentList } from "@/modules/payroll/components/payroll-money-lists";
import { PayslipTable } from "@/modules/payroll/components/payslip-table";
import { salaryDialogData } from "@/modules/payroll/components/salary-dialog-data";
import { PaidTooMuchNotice } from "@/modules/payroll/components/paid-too-much";
import { EMPLOYEE_STATUS, employeeStatus } from "@/modules/payroll/employee-status";
import { EMPLOYEE_DOCUMENT_LABELS, PAY_METHOD_LABELS } from "@/modules/payroll/payroll-input";
import { periodLabel } from "@/modules/payroll/payroll-periods";
import { readPaidTooMuch } from "@/modules/payroll/services/corrections";
import { EXPIRY_NOTICE_DAYS, getEmployee, getEmployeeBalances, listEmployeeDocuments, type EmployeeRecord } from "@/modules/payroll/services/employee-service";
import { getEmployeeLeave } from "@/modules/payroll/services/leave-service";
import { listEmployeeAdjustments, listEmployeeSalaries } from "@/modules/payroll/services/salary-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { PartyDetailsCard } from "@/modules/shared/party-page";

const TABS = { overview: "Overview", salary: "Salary", payslips: "Payslips", payments: "Payments", advances: "Advances", leave: "Leave", files: "Attachments" } as const;
type Tab = keyof typeof TABS;

export default async function EmployeePage({ params, searchParams }: {
  params: Promise<{ businessId: string; employeeId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId, employeeId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "payroll");
  const employee = getEmployee(businessId, user.id, employeeId);
  if (!employee) notFound();
  const status = employeeStatus(employee, getBusinessTodayIso());
  const currency = access.business.currency;
  const base = `/b/${businessId}/payroll`;
  const pageHref = `${base}/employees/${employeeId}`;
  const [files] = attachmentsTab(businessId, user.id, access, "employee", employeeId);
  const tabs = (Object.keys(TABS) as Tab[]).filter((key) => key !== "files" || files);
  const tab: Tab = tabs.find((key) => key === query.tab) ?? "overview";
  const tabHref = (key: Tab) => (key === "overview" ? pageHref : `${pageHref}?tab=${key}`);
  const snapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));
  // The shared lists, holding only this employee's rows.
  const own = { ...await loadDocumentListParams(searchParams), employeeId };
  const listProps = { businessId, currency, employeeId };

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Employees", href: `${base}/employees` }, { label: employee.name }]} />
      <PageHeader
        title={employee.name}
        badges={status !== "active" && <Badge tone={EMPLOYEE_STATUS[status].tone}>{EMPLOYEE_STATUS[status].label}</Badge>}
      >
        {status === "active" && <Button press permission="create" asChild variant="secondary"><DetourLink back="cancel" href={`${base}/advances/new?employeeId=${employeeId}`}><HandCoins className="size-4" /> Give advance</DetourLink></Button>}
        <Button press permission="edit" asChild variant="secondary"><DetourLink back="pass" href={`${pageHref}/edit`}><Pencil className="size-4" /> Edit</DetourLink></Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="secondary" size="icon" aria-label="More"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem permission="create" asChild><DetourLink back="cancel" href={`${base}/payslips/new?employeeId=${employeeId}`}><ReceiptText className="size-4 text-muted-foreground" /> New payslip</DetourLink></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href={`${base}/end-of-service/${employeeId}`}><DoorOpen className="size-4 text-muted-foreground" /> End of service</Link></DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </PageHeader>
      {employee.leavingDate && <PaidTooMuchNotice businessId={businessId} currency={currency} entries={readPaidTooMuch(getBusinessDb(businessId, user.id).sqlite, { employeeId }).get(employeeId) ?? []} className="mb-5" />}
      <TabNav className="mb-5" ariaLabel="Employee sections" active={tab} items={tabs.map((key) => ({ key, label: key === "files" ? files.label : TABS[key], href: tabHref(key) }))} />

      {tab === "overview" && <Overview businessId={businessId} userId={user.id} employee={employee} pageHref={pageHref} />}
      {tab === "salary" && (
        <EmployeeSalary {...salaryDialogData(businessId, user.id, employee)} history={listEmployeeSalaries(businessId, user.id, employeeId)} adjustments={listEmployeeAdjustments(businessId, user.id, employeeId)} serverSnapshot={snapshots["employee-adjustments"]} />
      )}
      {tab === "payslips" && <PayslipTable {...listProps} list={listDocuments("payslip", businessId, user.id, own)} serverSnapshot={snapshots["employee-payslips"]} />}
      {tab === "payments" && <EmployeePaymentList {...listProps} list={listDocuments("employee-payment", businessId, user.id, own)} serverSnapshot={snapshots["employee-payments"]} />}
      {tab === "advances" && <AdvanceList {...listProps} list={listDocuments("employee-advance", businessId, user.id, own)} serverSnapshot={snapshots["employee-advances"]} />}
      {tab === "leave" && <EmployeeLeave businessId={businessId} {...getEmployeeLeave(businessId, user.id, employee)} today={getBusinessTodayIso()} serverSnapshot={snapshots["employee-leave"]} />}
      {tab === "files" && files?.content}
    </div>
  );
}

function Overview({ businessId, userId, employee, pageHref }: { businessId: string; userId: string; employee: EmployeeRecord; pageHref: string }) {
  const currency = getBaseCurrency(getBusinessDb(businessId, userId).sqlite);
  const money = (minor: number) => formatMoney(minor, currency.code, currency.minor_unit);
  const definitions = listCustomFieldDefinitions(businessId, userId, "employee");
  const values = definitions.length ? getCustomFieldValuesForEntities(businessId, userId, "employee", [employee.id]).get(employee.id) ?? {} : {};
  const documents = listEmployeeDocuments(businessId, userId, employee.id);
  const balances = getEmployeeBalances(businessId, userId, employee);
  const salaryDialog = salaryDialogData(businessId, userId, employee);
  const coming = listEmployeeSalaries(businessId, userId, employee.id).filter((salary) => salary.state === "coming").at(-1);
  const today = getBusinessTodayIso();
  const soon = addDaysIso(today, EXPIRY_NOTICE_DAYS);
  const number = (value: string | null) => value && <span className="tabular">{value}</span>;
  const row = (label: string, value: string, href?: string) => (
    <div className="flex justify-between gap-4 py-2">
      <dt className="text-muted-foreground">{href ? <Link href={href} className="hover:text-primary hover:underline">{label}</Link> : label}</dt>
      <dd className="tabular text-right">{value}</dd>
    </div>
  );
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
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
            ...(employee.dateOfBirth ? [{ label: "Date of birth", value: formatDate(employee.dateOfBirth) }] : []),
            { label: "Phone", value: employee.phone },
            { label: "Email", value: employee.email },
            { label: "Paid by", value: PAY_METHOD_LABELS[employee.payMethod] },
            ...(employee.payMethod !== "cash" ? [{ label: "IBAN", value: number(employee.iban) }] : []),
            ...(employee.payMethod === "wps" ? [{ label: "Bank routing code", value: number(employee.bankRoutingCode) }, { label: "MOHRE person ID", value: number(employee.molPersonId) }] : []),
            ...(employee.address ? [{ label: "Address", value: employee.address, wide: true }] : []),
            ...(employee.notes ? [{ label: "Notes", value: employee.notes, wide: true }] : []),
          ]}
        />
        {documents.length > 0 && (
          <section aria-label="Documents" className="rounded-lg border border-border bg-surface-raised p-5">
            <h2 className="text-base font-semibold">Documents</h2>
            <ul className="mt-3 divide-y divide-border text-sm">
              {documents.map((document) => (
                <li key={document.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                  <span className="w-28 shrink-0 sm:w-36">{EMPLOYEE_DOCUMENT_LABELS[document.type] ?? document.type}</span>
                  <span className="tabular min-w-0 flex-1 truncate text-muted-foreground">{document.number || "—"}</span>
                  {document.expiryDate && (
                    <Badge tone={document.expiryDate < today ? "danger" : document.expiryDate <= soon ? "warning" : "neutral"}>
                      {document.expiryDate < today ? "Expired" : "Expires"} {formatDate(document.expiryDate)}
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
      <div className="space-y-5">
        <section aria-label="Monthly salary" className="rounded-lg border border-border bg-surface-raised p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Monthly salary</h2>
            <ChangeSalaryButton {...salaryDialog} />
          </div>
          {employee.payItems.length > 0 ? (
            <dl className="mt-3 divide-y divide-border text-sm">
              {employee.payItems.map((item) => <div key={item.itemId}>{row(item.name, `${item.type === "deduction" ? "-" : ""}${money(item.amountMinor)}`)}</div>)}
              <div className="flex justify-between gap-4 py-2 font-semibold">
                <dt>Total</dt>
                <dd className="money">{money(employee.payItems.reduce((sum, item) => sum + (item.type === "deduction" ? -item.amountMinor : item.amountMinor), 0))}</dd>
              </div>
            </dl>
          ) : !coming && <p className="mt-3 text-sm text-muted-foreground">No salary set</p>}
          {coming && (
            <Link href={`${pageHref}?tab=salary`} className="mt-3 flex justify-between gap-4 text-sm text-primary hover:underline">
              <span>From {periodLabel(coming.fromPeriod)}</span><span className="money">{money(coming.monthlyMinor)}</span>
            </Link>
          )}
        </section>
        <section aria-label="Balances" className="rounded-lg border border-border bg-surface-raised p-5">
          <h2 className="text-base font-semibold">Balances</h2>
          <dl className="mt-3 divide-y divide-border text-sm">
            {row("Salary due", money(balances.salaryDueMinor), `${pageHref}?tab=payslips`)}
            {row("Advances left", money(balances.advanceBalanceMinor), `${pageHref}?tab=advances`)}
            {balances.leaveLeftMicros !== null && row("Annual leave left", `${leaveDays(balances.leaveLeftMicros)} days`, `${pageHref}?tab=leave`)}
            {balances.gratuityMinor !== null && row("Gratuity to date", money(balances.gratuityMinor), `/b/${businessId}/payroll/end-of-service/${employee.id}`)}
          </dl>
        </section>
      </div>
    </div>
  );
}
