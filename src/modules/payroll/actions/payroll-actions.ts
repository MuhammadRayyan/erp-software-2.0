"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInputSavePermission, requirePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { matchRecordedLine, watchBankMatch } from "@/modules/banking/matching-service";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import {
  advanceInputSchema, advanceRepaymentInputSchema, advanceRepaymentsInputSchema, departmentNameSchema, employeeInputSchema, leaveInputSchema, paySalariesInputSchema, payrollEntriesInputSchema, payrollMonthInputSchema, payslipInputSchema,
  payslipItemInputSchema, raiseInputSchema, salaryInputSchema, salaryPaymentInputSchema, wpsCompanyInputSchema,
} from "../payroll-input";
import { isPeriod } from "../payroll-periods";
import { deleteDraftAdvance, postDraftAdvance, recordAdvanceRepayment, recordAdvanceRepayments, saveAdvance, voidAdvance, voidAdvanceRepayment } from "../services/advance-service";
import { createDepartment, deleteDepartment, renameDepartment, setDepartmentsActive } from "../services/department-service";
import { activateEmployees, listEmployeesPaginated, recordLastWorkingDay, saveEmployee, type EmployeeListRow } from "../services/employee-service";
import { postGratuityAccrual, reverseGratuityAccrual } from "../services/gratuity-accrual-service";
import { deleteLeave, saveLeave } from "../services/leave-service";
import { saveWpsCompany } from "../services/wps-service";
import { getMonthPay, previewMonthGratuity, saveEntries, savePayrollMonth, type GratuityToSetAside, type MonthPayDetail, type MonthResult } from "../services/payroll-month-service";
import { deletePayslipItem, movePayslipItem, savePayslipItem, setPayslipItemsActive } from "../services/payslip-item-service";
import { deleteDraftPayslip, getPayslipDefaults, postPayslipToLedger, savePayslip, voidPayslip } from "../services/payslip-service";
import { deleteDraftSalaryPayment, paySalaries, postDraftSalaryPayment, saveSalaryPayment, voidSalaryPayment } from "../services/salary-payment-service";
import { deleteSalary, getRaiseBasis, previewSalaryDifference, raiseSalaries, saveSalary, type RaiseBasis, type SalaryPreview } from "../services/salary-service";

/** Payroll screens show each other's figures (paid, owed, balances), so a change refreshes them all. */
const refresh = (businessId: string) => revalidatePath(`/b/${businessId}/payroll`, "layout");
/** Money moved: the bank pages and the overview show it too. */
function refreshMoney(businessId: string) {
  refresh(businessId);
  revalidatePath(`/b/${businessId}/banking`, "layout");
  revalidatePath(`/b/${businessId}/overview`);
}
const failed = (error: unknown, fallback: string) => ({ error: actionErrorMessage(error, fallback) });
const customFieldsSchema = z.record(z.string(), z.string()).optional();
const intentSchema = z.enum(["draft", "post"]);

// Employees and departments

export async function saveEmployeeAction(businessId: string, input: unknown, customFieldValues?: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = employeeInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const custom = customFieldsSchema.safeParse(customFieldValues);
    if (!custom.success) return { error: "Check the custom fields." };
    const id = saveEmployee(businessId, user.id, parsed.data, custom.data);
    refresh(businessId);
    return { id };
  } catch (error) { return failed(error, "The employee could not be saved."); }
}

/** Every employee the list's filters match, for its CSV (the page holds one page). */
export async function exportEmployeesAction(businessId: string, query: unknown): Promise<{ rows?: EmployeeListRow[]; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "export");
    const parsed = z.object({ q: z.string().max(200), status: z.string().max(20), departmentId: z.string().max(80), sort: z.string().max(40), dir: z.enum(["asc", "desc"]) }).partial().safeParse(query);
    return { rows: listEmployeesPaginated(businessId, user.id, parsed.success ? parsed.data : {}, { all: true }).rows };
  } catch (error) { return failed(error, "The list couldn't be exported. Try again."); }
}

export async function activateEmployeesAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "edit");
  const result = activateEmployees(businessId, user.id, z.array(z.string()).parse(ids));
  refresh(businessId);
  return result;
}

/** Deactivating somebody: from the day after this one they have left. */
export async function recordLastWorkingDayAction(businessId: string, ids: string[], lastDay: string): Promise<ActionResult<{ result: BatchActionResult }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    const result = recordLastWorkingDay(businessId, user.id, z.array(z.string()).parse(ids), z.string().parse(lastDay));
    refresh(businessId);
    return { result };
  } catch (error) { return failed(error, "The last working day could not be saved."); }
}

export async function createDepartmentAction(businessId: string, name: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "create");
    const parsed = departmentNameSchema.safeParse(name);
    if (!parsed.success) return zodActionError(parsed.error);
    const id = createDepartment(businessId, user.id, parsed.data);
    refresh(businessId);
    return { id };
  } catch (error) { return failed(error, "The department could not be added."); }
}

export async function renameDepartmentAction(businessId: string, id: string, name: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    const parsed = departmentNameSchema.safeParse(name);
    if (!parsed.success) return zodActionError(parsed.error);
    renameDepartment(businessId, user.id, id, parsed.data);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The department could not be renamed."); }
}

export async function setDepartmentsActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "edit");
  const result = setDepartmentsActive(businessId, user.id, ids, active);
  refresh(businessId);
  return result;
}

export async function deleteDepartmentAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    deleteDepartment(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The department could not be deleted."); }
}

// Salaries and leave

export async function saveSalaryAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    const parsed = salaryInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    saveSalary(businessId, user.id, parsed.data);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The salary could not be saved."); }
}

/** What a raise for several employees starts from in the chosen month. */
export async function getRaiseBasisAction(businessId: string, employeeIds: string[], fromPeriod: string): Promise<ActionResult<{ rows: RaiseBasis[] }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "view");
    if (!isPeriod(fromPeriod)) return { error: "Choose a month." };
    return { rows: getRaiseBasis(businessId, user.id, z.array(z.string()).max(500).parse(employeeIds), fromPeriod) };
  } catch (error) { return failed(error, "The salaries could not be read."); }
}

/** One raise for several employees. */
export async function raiseSalariesAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    const parsed = raiseInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    raiseSalaries(businessId, user.id, parsed.data);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The salaries could not be saved."); }
}

/** What a salary starting in a month already posted leaves to pay, or what was paid above it; neither while the form is not complete. */
export async function previewSalaryDifferenceAction(businessId: string, input: unknown): Promise<SalaryPreview> {
  const { user } = await requirePermission(businessId, "payroll", "view");
  const parsed = salaryInputSchema.safeParse(input);
  const none = { difference: null, paidAbove: null, overtime: null };
  if (!parsed.success) return none;
  try { return previewSalaryDifference(businessId, user.id, parsed.data); } catch { return none; }
}

export async function deleteSalaryAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    deleteSalary(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The salary could not be deleted."); }
}

export async function saveLeaveAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = leaveInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    saveLeave(businessId, user.id, parsed.data);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The leave could not be saved."); }
}

export async function deleteLeaveAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    deleteLeave(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The leave could not be deleted."); }
}

// Payslip items

export async function savePayslipItemAction(businessId: string, input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = payslipItemInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const id = savePayslipItem(businessId, user.id, parsed.data);
    refresh(businessId);
    return { id };
  } catch (error) { return failed(error, "The payslip item could not be saved."); }
}

export async function setPayslipItemsActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "edit");
  const result = setPayslipItemsActive(businessId, user.id, ids, active);
  refresh(businessId);
  return result;
}

export async function movePayslipItemAction(businessId: string, id: string, direction: "up" | "down"): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "edit");
    movePayslipItem(businessId, user.id, id, direction === "up" ? "up" : "down");
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The payslip item could not be moved."); }
}

export async function deletePayslipItemAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    deletePayslipItem(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The payslip item could not be deleted."); }
}

// Payslips and the month

/** What a payslip for this employee and month starts with. */
export async function getPayslipDefaultsAction(businessId: string, employeeId: string, period: string, excludePayslipId?: string): Promise<ActionResult<{ defaults: ReturnType<typeof getPayslipDefaults> }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "view");
    if (!isPeriod(period)) return { error: "Choose a month." };
    return { defaults: getPayslipDefaults(businessId, user.id, employeeId, period, { excludePayslipId }) };
  } catch (error) { return failed(error, "The employee's salary could not be read."); }
}

export async function savePayslipAction(businessId: string, input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = payslipInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const id = savePayslip(businessId, user.id, parsed.data);
    refreshMoney(businessId);
    return { id };
  } catch (error) { return failed(error, "The payslip could not be saved."); }
}

export async function postPayslipAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    postPayslipToLedger(businessId, user.id, id);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The payslip could not be posted."); }
}

export async function voidPayslipAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    voidPayslip(businessId, user.id, id);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The payslip could not be cancelled."); }
}

export async function deleteDraftPayslipAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "payroll", id);
    deleteDraftPayslip(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The draft could not be deleted."); }
}

export async function batchPostPayslipsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "post");
  const result = runBatch(ids, (id) => postPayslipToLedger(businessId, user.id, id));
  refreshMoney(businessId);
  return result;
}

export async function batchVoidPayslipsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "delete");
  const result = runBatch(ids, (id) => voidPayslip(businessId, user.id, id));
  refreshMoney(businessId);
  return result;
}

export async function batchDeleteDraftPayslipsAction(businessId: string, ids: string[]): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "delete");
  const result = runBatch(ids, (id) => deleteDraftPayslip(businessId, user.id, id));
  refresh(businessId);
  return result;
}

/** One person's pay for a month, for the side panel. */
export async function getMonthPayAction(businessId: string, employeeId: string, period: string): Promise<ActionResult<{ pay: MonthPayDetail }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "view");
    return { pay: getMonthPay(businessId, user.id, employeeId, period) };
  } catch (error) { return failed(error, "The pay could not be read."); }
}

export async function saveEntriesAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "create");
    const parsed = payrollEntriesInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    saveEntries(businessId, user.id, parsed.data);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The amounts could not be saved."); }
}

export async function previewMonthGratuityAction(businessId: string, period: string): Promise<{ gratuity: GratuityToSetAside | null }> {
  const { user } = await requirePermission(businessId, "payroll", "view");
  try { return { gratuity: isPeriod(period) ? previewMonthGratuity(businessId, user.id, period) : null }; } catch { return { gratuity: null }; }
}

export async function savePayrollMonthAction(businessId: string, input: unknown): Promise<ActionResult<{ result: MonthResult }>> {
  try {
    // Whoever approves posts what is a draft already; making a payslip asks for the right to create as well.
    const { user } = await requirePermission(businessId, "payroll", (input as { post?: unknown } | null)?.post === false ? "create" : "post");
    const parsed = payrollMonthInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const result = savePayrollMonth(businessId, user.id, parsed.data);
    refreshMoney(businessId);
    return { result };
  } catch (error) { return failed(error, "The payslips could not be made."); }
}

// Advances

export async function saveAdvanceAction(businessId: string, input: unknown, intent: unknown): Promise<ActionResult<{ id: string; openedLines: string }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = advanceInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const openedLines = watchBankMatch(businessId, user.id, "employee_advance", parsed.data.id || "");
    const id = saveAdvance(businessId, user.id, parsed.data, intentSchema.parse(intent));
    matchRecordedLine(businessId, user.id, input, "employee_advance", [id]);
    refreshMoney(businessId);
    return { id, openedLines: openedLines() };
  } catch (error) { return failed(error, "The advance could not be saved."); }
}

export async function postAdvanceAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    postDraftAdvance(businessId, user.id, id);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The advance could not be posted."); }
}

export async function voidAdvanceAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    voidAdvance(businessId, user.id, id);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The advance could not be cancelled."); }
}

export async function deleteDraftAdvanceAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "payroll", id);
    deleteDraftAdvance(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The draft could not be deleted."); }
}

export async function recordAdvanceRepaymentAction(businessId: string, advanceId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    const parsed = advanceRepaymentInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    recordAdvanceRepayment(businessId, user.id, advanceId, parsed.data);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The repayment could not be recorded."); }
}

/** The receipt form's way: one or more advances of an employee at once. */
export async function recordAdvanceRepaymentsAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    const parsed = advanceRepaymentsInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    matchRecordedLine(businessId, user.id, input, "employee_advance_repayment", recordAdvanceRepayments(businessId, user.id, parsed.data));
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The repayment could not be recorded."); }
}

export async function voidAdvanceRepaymentAction(businessId: string, repaymentId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    voidAdvanceRepayment(businessId, user.id, repaymentId);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The repayment could not be cancelled."); }
}

// Salary payments

export async function saveSalaryPaymentAction(businessId: string, input: unknown, intent: unknown): Promise<ActionResult<{ ids: string[]; openedLines: string }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = salaryPaymentInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const openedLines = watchBankMatch(businessId, user.id, "salary_payment", parsed.data.id || "");
    const ids = saveSalaryPayment(businessId, user.id, parsed.data, intentSchema.parse(intent));
    matchRecordedLine(businessId, user.id, input, "salary_payment", ids);
    refreshMoney(businessId);
    return { ids, openedLines: openedLines() };
  } catch (error) { return failed(error, "The salary payment could not be saved."); }
}

/** The company's numbers the WPS file lacks. */
export async function saveWpsCompanyAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    const parsed = wpsCompanyInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    saveWpsCompany(businessId, user.id, parsed.data);
    refresh(businessId);
    revalidatePath(`/b/${businessId}/settings`, "layout");
    return {};
  } catch (error) { return failed(error, "The number could not be saved."); }
}

/** Pays a month's salaries, one payment per account. */
export async function paySalariesAction(businessId: string, input: unknown, asked: unknown = "post"): Promise<ActionResult<{ ids: string[] }>> {
  try {
    const intent = intentSchema.parse(asked);
    const { user } = await requirePermission(businessId, "payroll", intent === "post" ? "post" : "create");
    const parsed = paySalariesInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const ids = paySalaries(businessId, user.id, parsed.data, intent);
    refreshMoney(businessId);
    return { ids };
  } catch (error) { return failed(error, "The salaries could not be paid."); }
}

export async function postSalaryPaymentAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    postDraftSalaryPayment(businessId, user.id, id);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The salary payment could not be posted."); }
}

export async function voidSalaryPaymentAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    voidSalaryPayment(businessId, user.id, id);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The salary payment could not be cancelled."); }
}

export async function deleteDraftSalaryPaymentAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "payroll", id);
    deleteDraftSalaryPayment(businessId, user.id, id);
    refresh(businessId);
    return {};
  } catch (error) { return failed(error, "The draft could not be deleted."); }
}

// Gratuity

export async function postGratuityAccrualAction(businessId: string, period: string): Promise<ActionResult<{ replaced: boolean }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "post");
    const { replaced } = postGratuityAccrual(businessId, user.id, period);
    refreshMoney(businessId);
    return { replaced };
  } catch (error) { return failed(error, "The gratuity could not be set aside."); }
}

export async function reverseGratuityAccrualAction(businessId: string, period: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    reverseGratuityAccrual(businessId, user.id, period);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "This month could not be undone."); }
}
