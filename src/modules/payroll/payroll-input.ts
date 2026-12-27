import { z } from "zod";
import { validIsoDate } from "@/core/dates";
import { isPeriod } from "./payroll-periods";

/** What the app itself uses a payslip item for; any other item is ordinary. */
export type PayslipItemKind = "basic" | "overtime" | "bonus" | "gratuity" | "leave_salary" | "advance" | "unpaid_leave";

export const PAY_METHODS = ["wps", "bank", "cash"] as const;
export type PayMethod = (typeof PAY_METHODS)[number];
export const PAY_METHOD_LABELS: Record<PayMethod, string> = { wps: "WPS", bank: "Bank transfer", cash: "Cash" };

export const EMPLOYEE_DOCUMENT_TYPES = ["emirates_id", "passport", "visa", "labour_card", "insurance", "driving_licence", "contract", "other"] as const;
export type EmployeeDocumentType = (typeof EMPLOYEE_DOCUMENT_TYPES)[number];
export const EMPLOYEE_DOCUMENT_LABELS: Record<EmployeeDocumentType, string> = {
  emirates_id: "Emirates ID", passport: "Passport", visa: "Visa", labour_card: "Labour card", insurance: "Health insurance", driving_licence: "Driving licence", contract: "Contract", other: "Other",
};

const date = (message = "Enter a date") => z.string().refine((value) => Boolean(validIsoDate(value)), message);
const optionalDate = z.union([z.literal(""), date()]).nullish().transform((value) => value || null);
const optionalText = (max: number) => z.string().trim().max(max).nullish().transform((value) => value || null);
const period = z.string().refine(isPeriod, "Choose a month");
const amount = (message = "Enter an amount") => z.number().int().safe().positive(message);

export const departmentNameSchema = z.string().trim().min(1, "Enter a department name").max(80);

export const employeeInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, "Enter the employee's name").max(160),
  /** The Employee ID; left empty on a new employee, the next number is used. */
  code: optionalText(40),
  email: z.union([z.literal(""), z.email("Enter a valid email address")]).nullish().transform((value) => value || null),
  phone: optionalText(40),
  address: optionalText(500),
  designation: optionalText(120),
  nationality: optionalText(80),
  departmentId: optionalText(80),
  joiningDate: optionalDate,
  leavingDate: optionalDate,
  payMethod: z.enum(PAY_METHODS).default("wps"),
  molPersonId: optionalText(40),
  bankRoutingCode: optionalText(20),
  iban: optionalText(40),
  gratuityEligible: z.boolean().default(true),
  notes: optionalText(2_000),
  isActive: z.boolean().default(true),
  documents: z.array(z.object({ type: z.enum(EMPLOYEE_DOCUMENT_TYPES), number: optionalText(80), expiryDate: optionalDate })).max(30).default([]),
  payItems: z.array(z.object({ itemId: z.string().min(1, "Choose an item"), amountMinor: z.number().int().safe().min(0) })).max(40).default([]),
}).superRefine((employee, context) => {
  if (employee.joiningDate && employee.leavingDate && employee.leavingDate < employee.joiningDate) {
    context.addIssue({ code: "custom", path: ["leavingDate"], message: "The leaving date is before the joining date" });
  }
  const items = employee.payItems.map((row) => row.itemId);
  if (new Set(items).size !== items.length) context.addIssue({ code: "custom", path: ["payItems"], message: "Each salary item can be used once" });
});
export type EmployeeInput = z.input<typeof employeeInputSchema>;

export const payslipItemInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Enter a name").max(120),
  type: z.enum(["earnings", "deduction"]),
  accountId: z.string().min(1, "Choose an account"),
  description: optionalText(500),
  isVariable: z.boolean().optional(),
  isActive: z.boolean().optional(),
});
export type PayslipItemInput = z.input<typeof payslipItemInputSchema>;

export const payslipInputSchema = z.object({
  id: z.string().optional(),
  payslipNumber: optionalText(40),
  employeeId: z.string().min(1, "Choose an employee"),
  period,
  date: date(),
  notes: optionalText(2_000),
  lines: z.array(z.object({
    itemId: z.string().nullish(),
    type: z.enum(["earnings", "deduction"]),
    description: z.string().trim().min(1, "Describe every line").max(500),
    /** Ignored on a line that takes back an advance: it clears the advance's own account. */
    accountId: z.string().min(1, "Choose an account on every line"),
    amountMinor: z.number().int().safe().min(0, "Line amounts must be non-negative."),
    /** Days, on an unpaid leave line. */
    quantityMicros: z.number().int().min(0).max(31_000_000, "A month has at most 31 days").nullish(),
    advanceId: z.string().nullish(),
  })).max(100).refine((lines) => lines.some((line) => line.type === "earnings"), "Payslip must contain at least one earnings line."),
  /** On a final payslip: the last working day, kept on the employee as well. */
  leavingDate: optionalDate,
  /** Post it as well. */
  autoPost: z.boolean().optional(),
});
export type PayslipInput = z.input<typeof payslipInputSchema>;

export const advanceInputSchema = z.object({
  id: z.string().optional(),
  employeeId: z.string().min(1, "Choose an employee"),
  date: date(),
  amountMinor: amount(),
  /** Taken from each salary; empty: all of it from the first one. */
  monthlyDeductionMinor: z.number().int().safe().positive("Enter an amount").nullish().transform((value) => value ?? null),
  deductFrom: period,
  /** Empty: it was given earlier, before the books started or in an entry already in them. */
  bankAccountId: optionalText(80),
  reference: optionalText(200),
  notes: optionalText(2_000),
});
export type AdvanceInput = z.input<typeof advanceInputSchema>;

export const advanceRepaymentInputSchema = z.object({
  date: date(),
  amountMinor: amount(),
  bankAccountId: z.string().min(1, "Choose an account"),
  reference: optionalText(200),
});
export type AdvanceRepaymentInput = z.input<typeof advanceRepaymentInputSchema>;

export const salaryPaymentInputSchema = z.object({
  id: z.string().optional(),
  date: date(),
  bankAccountId: z.string().min(1, "Choose the account it is paid from"),
  reference: optionalText(200),
  notes: optionalText(2_000),
  lines: z.array(z.object({ payslipId: z.string().min(1), amountMinor: amount("Enter an amount for every employee") })).min(1, "Choose at least one payslip").max(2_000),
  /** One payment per employee, for transfers the bank shows one by one. */
  separately: z.boolean().optional(),
}).superRefine((payment, context) => {
  const ids = payment.lines.map((line) => line.payslipId);
  if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", path: ["lines"], message: "A payslip can be in a payment once" });
});
export type SalaryPaymentInput = z.input<typeof salaryPaymentInputSchema>;

export const payRunInputSchema = z.object({
  period,
  date: date(),
  rows: z.array(z.object({
    employeeId: z.string().min(1),
    /** The payslip the screen was opened with (PayRunRow.seen): saving over one changed since is refused. */
    seen: z.string().max(120).optional(),
    /** Take the employee's salary as it is now, for a draft made before it changed. */
    newSalary: z.boolean().default(false),
    /** Payslip item → amount, for the items that change every month. */
    extras: z.record(z.string(), z.number().int().safe().min(0)).default({}),
    /** Days of unpaid leave, in millionths: the pay of those days is taken off. */
    unpaidDaysMicros: z.number().int().min(0).max(31_000_000, "A month has at most 31 days").default(0),
    /** Advance → amount taken back; one left out is not deducted. */
    advances: z.record(z.string(), z.number().int().safe().min(0)).default({}),
  })).min(1, "Choose at least one employee").max(2_000),
  post: z.boolean().default(false),
});
export type PayRunInput = z.input<typeof payRunInputSchema>;
