import { addDaysIso, isDateOnly } from "@/core/dates";

/**
 * When an invoice is due. A customer or supplier either agreed a term (one of
 * Settings → Payment terms, or a number of days from an import) or nothing:
 * then the default of Settings applies. 0 days without a term is "nothing
 * agreed"; "Due on receipt" is a term of its own. Used by the forms, by copies
 * and by everything that makes an invoice (`getPaymentTermRules`).
 */
export type PaymentTermRule = { id: string | null; name: string; days: number; isEom: boolean };
export type PaymentTermRules = { terms: PaymentTermRule[]; /** Of the form's defaults, else the business. */ fallback: PaymentTermRule };
export type AgreedTerms = { paymentTermsId?: string | null; paymentTermsDays?: number | null } | null | undefined;

const daysTerm = (days: number): PaymentTermRule => ({ id: null, name: `${days} days`, days, isEom: false });
export const BUILT_IN_TERM = daysTerm(30);

/** What the customer or supplier agreed, or null. */
export function agreedTerm(terms: readonly PaymentTermRule[], party: AgreedTerms): PaymentTermRule | null {
  const chosen = party?.paymentTermsId ? terms.find((term) => term.id === party.paymentTermsId) : undefined;
  return chosen ?? (party?.paymentTermsDays ? daysTerm(party.paymentTermsDays) : null);
}

/** The due date under a term; end-of-month terms count from the last day of the month. */
export function calculateDueDate(issueDate: string, term: { days?: number; days_count?: number; is_eom?: boolean | number; term_type?: string; isEom?: boolean }): string {
  if (!isDateOnly(issueDate)) return issueDate;
  const days = Math.max(0, term.days ?? term.days_count ?? 0);
  if (!(term.isEom || term.is_eom === 1 || term.is_eom === true || term.term_type === "end_of_month")) return addDaysIso(issueDate, days);
  const [year, month] = issueDate.split("-").map(Number);
  return addDaysIso(new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10), days);
}

export const dueDateFor = (issueDate: string, party: AgreedTerms, rules: PaymentTermRules) =>
  calculateDueDate(issueDate, agreedTerm(rules.terms, party) ?? rules.fallback);

export const defaultTermLabel = (rules: PaymentTermRules) => `${rules.fallback.name} (default)`;
export const termLabel = (party: AgreedTerms, rules: PaymentTermRules) => agreedTerm(rules.terms, party)?.name ?? defaultTermLabel(rules);
