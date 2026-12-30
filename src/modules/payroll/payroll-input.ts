import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { validIsoDate } from "@/core/dates";
import { isPeriod } from "./payroll-periods";

/** The hours of 31 days, in millionths. */
export const MOST_HOURS = 744_000_000;

/** What the app itself uses a payslip item for; any other item is ordinary. */
export type PayslipItemKind = "basic" | "overtime" | "bonus" | "gratuity" | "leave_salary" | "salary_difference" | "advance" | "unpaid_leave";
/** Whether "Changes monthly" is the owner's choice: payroll counts on what the other built-in items are. */
export const canChangeMonthly = (kind: PayslipItemKind | null) => kind === null || kind === "overtime" || kind === "bonus";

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

/** What someone is paid every month, one amount per payslip item. */
const salaryItems = z.array(z.object({ itemId: z.string().min(1, "Choose an item"), amountMinor: z.number().int().safe().min(0) })).max(40)
  .refine((rows) => new Set(rows.map((row) => row.itemId)).size === rows.length, "Each salary item can be used once");

export const departmentNameSchema = z.string().trim().min(1, "Enter a department name").max(80);

export const employeeInputSchema = z.object({
  version: versionInput,
  id: z.string().optional(),
  name: z.string().trim().min(2, "Enter the employee's name").max(160),
  /** The Employee ID; left empty on a new employee, the next number is used. */
  code: optionalText(40),
  email: z.union([z.literal(""), z.email("Enter a valid email address")]).nullish().transform((value) => value || null),
  phone: optionalText(40),
  address: optionalText(500),
  designation: optionalText(120),
  nationality: optionalText(80),
  dateOfBirth: optionalDate,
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
  /** The salary a new employee starts with. Later ones are salary changes (salary-service.ts). */
  payItems: salaryItems.default([]),
  annualLeaveDays: z.number().int().min(0, "Enter the days a year").max(365).default(30),
}).superRefine((employee, context) => {
  if (employee.joiningDate && employee.leavingDate && employee.leavingDate < employee.joiningDate) {
    context.addIssue({ code: "custom", path: ["leavingDate"], message: "The leaving date is before the joining date" });
  }
});
export type EmployeeInput = z.input<typeof employeeInputSchema>;

export const salaryInputSchema = z.object({
  /** Corrects a salary entered before. */
  id: z.string().optional(),
  employeeId: z.string().min(1),
  /** The first month it is paid for. */
  fromPeriod: period,
  reason: optionalText(200),
  items: salaryItems.refine((rows) => rows.some((row) => row.amountMinor > 0), "Enter at least one amount"),
  /** Pay what months already posted fall short by with the next payslip. */
  payDifference: z.boolean().default(false),
  /** Take what months already posted paid above it off the next payslips. */
  takeBack: z.boolean().default(false),
});
export type SalaryInput = z.input<typeof salaryInputSchema>;

/** The same raise for several employees: a new basic salary each. */
export const raiseInputSchema = z.object({
  fromPeriod: period,
  reason: optionalText(200),
  payDifference: z.boolean().default(false),
  rows: z.array(z.object({ employeeId: z.string().min(1), basicMinor: amount("Enter a basic salary for every employee") })).min(1, "Choose at least one employee").max(500)
    .refine((rows) => new Set(rows.map((row) => row.employeeId)).size === rows.length, "An employee is in the list twice"),
});
export type RaiseInput = z.input<typeof raiseInputSchema>;

export const LEAVE_TYPES = ["annual", "sick", "unpaid", "maternity", "parental", "bereavement", "study", "other"] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export const LEAVE_TYPE_LABELS: Record<LeaveType | "balance", string> = {
  annual: "Annual leave", sick: "Sick leave", unpaid: "Unpaid leave", maternity: "Maternity leave", parental: "Parental leave", bereavement: "Bereavement leave", study: "Study leave", other: "Other paid leave", balance: "Balance",
};

export const leaveInputSchema = z.object({
  id: z.string().optional(),
  employeeId: z.string().min(1, "Choose an employee"),
  /** "balance": the days left on `fromDate`, from which the balance counts on. */
  type: z.enum([...LEAVE_TYPES, "balance"]),
  fromDate: date(),
  toDate: date(),
  /** In millionths; half days are allowed. */
  daysMicros: z.number().int().safe().min(-400_000_000).max(400_000_000),
  /** Annual leave left before this leave: kept as the balance of its first day. */
  leftBeforeMicros: z.number().int().safe().min(-400_000_000).max(400_000_000).nullish(),
  notes: optionalText(500),
}).superRefine((leave, context) => {
  if (leave.type === "balance") return;
  if (leave.toDate < leave.fromDate) return context.addIssue({ code: "custom", path: ["toDate"], message: "The last day is before the first day" });
  const most = (Date.parse(leave.toDate) - Date.parse(leave.fromDate)) / 86_400_000 + 1;
  if (leave.daysMicros <= 0) context.addIssue({ code: "custom", path: ["daysMicros"], message: "Enter at least half a day" });
  else if (leave.daysMicros > most * 1_000_000) context.addIssue({ code: "custom", path: ["daysMicros"], message: `Enter up to ${most} ${most === 1 ? "day" : "days"}` });
});
export type LeaveInput = z.input<typeof leaveInputSchema>;

export const payslipItemInputSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(1, "Enter a name").max(120),
  type: z.enum(["earnings", "deduction"]),
  accountId: z.string().min(1, "Choose an account"),
  description: optionalText(500),
  isVariable: z.boolean().optional(),
  isActive: z.boolean().optional(),
  /** Of overtime: 12500 for 1.25 times the basic hour. */
  rateBasisPoints: z.number().int().max(99_999, "Enter a rate below 10").optional(),
});
export type PayslipItemInput = z.input<typeof payslipItemInputSchema>;

export const payslipInputSchema = z.object({
  version: versionInput,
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
    /** Days of unpaid leave (31 at most) or of unused leave paid out; hours of overtime. */
    quantityMicros: z.number().int().min(0).max(9_999_000_000, "Enter fewer days").nullish(),
    advanceId: z.string().nullish(),
    /** The posted month the line corrects. */
    correctsPeriod: period.nullish(),
  })).max(100).refine((lines) => lines.some((line) => line.type === "earnings"), "Payslip must contain at least one earnings line."),
  /** On a final payslip: the last working day, kept on the employee as well. */
  leavingDate: optionalDate,
  /** When the lines of a new final payslip were worked out: what changed since then is looked at again. */
  openedAt: z.string().datetime().nullish(),
  /** Post it as well. */
  autoPost: z.boolean().optional(),
});
export type PayslipInput = z.input<typeof payslipInputSchema>;

export const advanceInputSchema = z.object({
  version: versionInput,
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

/** Money an employee hands back for one or more advances. */
export const advanceRepaymentsInputSchema = z.object({
  date: date(),
  bankAccountId: z.string().min(1, "Choose an account"),
  reference: optionalText(200),
  lines: z.array(z.object({ advanceId: z.string().min(1), amountMinor: amount() })).min(1, "Enter what is paid back").max(100),
});
export type AdvanceRepaymentsInput = z.input<typeof advanceRepaymentsInputSchema>;

export const salaryPaymentInputSchema = z.object({
  version: versionInput,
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

/** What is typed for one month. Only what is named changes; an amount equal to what the app works out by itself is not kept. */
export const payrollEntriesInputSchema = z.object({
  period,
  rows: z.array(z.object({
    employeeId: z.string().min(1),
    /** Payslip item → amount for the month, with a few words for the payslip. Hours of overtime, in millionths, without an amount are worked out. */
    items: z.record(z.string(), z.object({ amountMinor: z.number().int().safe().min(0), hoursMicros: z.number().int().min(0).max(MOST_HOURS, "A month has at most 744 hours").nullish(), note: optionalText(120) })).default({}),
    /** Days of unpaid leave, in millionths: the pay of those days is taken off. */
    unpaidDaysMicros: z.number().int().min(0).max(31_000_000, "A month has at most 31 days").nullish(),
    /** Advance → amount deducted; 0 skips the month. */
    advances: z.record(z.string(), z.number().int().safe().min(0)).default({}),
  })).min(1, "Choose at least one employee").max(2_000).refine((rows) => new Set(rows.map((row) => row.employeeId)).size === rows.length, "An employee is in the list twice"),
});
export type PayrollEntriesInput = z.input<typeof payrollEntriesInputSchema>;

export const payrollMonthInputSchema = z.object({
  period,
  /** The date of the payslips it makes; a draft keeps its own. */
  date: date(),
  /** Net pay as the screen showed it: a change made meanwhile is not posted unseen. */
  rows: z.array(z.object({ employeeId: z.string().min(1), /** A further payslip of theirs, already a draft. */ payslipId: z.string().optional(), netMinor: z.number().int().safe() })).min(1, "Choose at least one employee").max(2_000)
    .refine((rows) => new Set(rows.map((row) => row.payslipId ?? row.employeeId)).size === rows.length, "An employee is in the list twice"),
  /** Off: they stay drafts. */
  post: z.boolean().default(true),
  /** Book the gratuity earned in the month as well. */
  setGratuityAside: z.boolean().default(false),
});
export type PayrollMonthInput = z.input<typeof payrollMonthInputSchema>;

/** The company's two numbers in the WPS file, typed where the file is made. Only what is typed is saved. */
export const wpsCompanyInputSchema = z.object({ establishmentId: optionalText(40), routingCode: optionalText(20) }).refine((data) => data.establishmentId || data.routingCode, "Enter the number");
export type WpsCompanyInput = z.input<typeof wpsCompanyInputSchema>;

export const paySalariesInputSchema = z.object({
  date: date(),
  reference: optionalText(200),
  /** One salary payment each, so that WPS, transfers and cash can leave from different accounts. */
  groups: z.array(z.object({ bankAccountId: z.string().min(1, "Choose the account it is paid from"), lines: z.array(z.object({ payslipId: z.string().min(1), amountMinor: amount() })).min(1).max(2_000) })).min(1, "Choose at least one payslip").max(10),
});
export type PaySalariesInput = z.input<typeof paySalariesInputSchema>;
