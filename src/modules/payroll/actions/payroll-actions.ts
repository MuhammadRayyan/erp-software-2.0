"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInputSavePermission, requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import {
  advanceInputSchema, advanceRepaymentInputSchema, departmentNameSchema, employeeInputSchema, payRunInputSchema, payslipInputSchema, payslipItemInputSchema, salaryPaymentInputSchema,
} from "../payroll-input";
import { isPeriod } from "../payroll-periods";
import { deleteDraftAdvance, postDraftAdvance, recordAdvanceRepayment, saveAdvance, voidAdvance, voidAdvanceRepayment } from "../services/advance-service";
import { createDepartment, deleteDepartment, renameDepartment, setDepartmentsActive } from "../services/department-service";
import { saveEmployee, setEmployeesActive } from "../services/employee-service";
import { postGratuityAccrual, reverseGratuityAccrual } from "../services/gratuity-accrual-service";
import { savePayRun, type PayRunResult } from "../services/pay-run-service";
import { deletePayslipItem, movePayslipItem, savePayslipItem, setPayslipItemsActive } from "../services/payslip-item-service";
import { deleteDraftPayslip, getPayslipDefaults, postPayslipToLedger, savePayslip, voidPayslip } from "../services/payslip-service";
import { deleteDraftSalaryPayment, postDraftSalaryPayment, saveSalaryPayment, voidSalaryPayment } from "../services/salary-payment-service";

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

export async function setEmployeesActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "payroll", "edit");
  const result = setEmployeesActive(businessId, user.id, ids, active);
  refresh(businessId);
  return result;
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

// Payslips and the pay run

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
  } catch (error) { return failed(error, "The payslip could not be voided."); }
}

export async function deleteDraftPayslipAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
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

export async function savePayRunAction(businessId: string, input: unknown): Promise<ActionResult<{ result: PayRunResult }>> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "create");
    const parsed = payRunInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const result = savePayRun(businessId, user.id, parsed.data);
    refreshMoney(businessId);
    return { result };
  } catch (error) { return failed(error, "The payslips could not be saved."); }
}

// Advances

export async function saveAdvanceAction(businessId: string, input: unknown, intent: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = advanceInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const id = saveAdvance(businessId, user.id, parsed.data, intentSchema.parse(intent));
    refreshMoney(businessId);
    return { id };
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
  } catch (error) { return failed(error, "The advance could not be voided."); }
}

export async function deleteDraftAdvanceAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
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

export async function voidAdvanceRepaymentAction(businessId: string, repaymentId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    voidAdvanceRepayment(businessId, user.id, repaymentId);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The repayment could not be voided."); }
}

// Salary payments

export async function saveSalaryPaymentAction(businessId: string, input: unknown, intent: unknown): Promise<ActionResult<{ ids: string[] }>> {
  try {
    const { user } = await requireInputSavePermission(businessId, "payroll", input);
    const parsed = salaryPaymentInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    const ids = saveSalaryPayment(businessId, user.id, parsed.data, intentSchema.parse(intent));
    refreshMoney(businessId);
    return { ids };
  } catch (error) { return failed(error, "The salary payment could not be saved."); }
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
  } catch (error) { return failed(error, "The salary payment could not be voided."); }
}

export async function deleteDraftSalaryPaymentAction(businessId: string, id: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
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
  } catch (error) { return failed(error, "The gratuity accrual could not be posted."); }
}

export async function reverseGratuityAccrualAction(businessId: string, period: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "payroll", "delete");
    reverseGratuityAccrual(businessId, user.id, period);
    refreshMoney(businessId);
    return {};
  } catch (error) { return failed(error, "The gratuity accrual could not be reversed."); }
}
