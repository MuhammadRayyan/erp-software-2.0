import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getBusinessDb } from "@/core/db/business";
import { minorToDecimalString } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { saveBankTransaction } from "./bank-transaction-service";
import { directEntryRefusal } from "@/modules/accounting/direct-accounts";
import { isSelfAssessedVatCategory, taxCodeUsableFor } from "@/modules/tax/uae-vat-config";
import { actionErrorMessage } from "@/lib/action-result";
import { findProbableEntries } from "./matching-service";
import type { StatementLineRow } from "./statement-service";

export type BankRuleDirection = "money_in" | "money_out" | "both";
export type BankRuleMatchField = "description" | "reference" | "any";
export type BankRuleMatchType = "contains" | "exact" | "starts_with";

export type BankRule = {
  id: string;
  name: string;
  rule_order: number;
  direction: BankRuleDirection;
  match_field: BankRuleMatchField;
  match_type: BankRuleMatchType;
  match_text: string;
  bank_account_id: string | null;
  target_account_id: string;
  target_tax_code_id: string | null;
  auto_description: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
  bank_account_name?: string | null;
  target_account_name?: string | null;
  target_tax_code_name?: string | null;
  /** Why the rule can't record anything with its account; null when it can. */
  account_refusal?: string | null;
};

export const bankRuleInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a rule name").max(120),
  ruleOrder: z.number().int().optional().default(0),
  direction: z.enum(["money_in", "money_out", "both"]).default("both"),
  matchField: z.enum(["description", "reference", "any"]).default("any"),
  matchType: z.enum(["contains", "exact", "starts_with"]).default("contains"),
  matchText: z.string().trim().min(1, "Enter text to match against").max(200),
  bankAccountId: z.union([z.literal(""), z.string().uuid()]).optional().nullable(),
  targetAccountId: z.string().min(1, "Choose an account"),
  targetTaxCodeId: z.union([z.literal(""), z.string()]).optional().nullable(),
  autoDescription: z.string().trim().max(300).optional().nullable(),
  isActive: z.boolean().optional().default(true),
});

export type BankRuleInput = z.input<typeof bankRuleInputSchema>;

export function listBankRules(
  businessId: string,
  userId: string,
  bankAccountId?: string,
): BankRule[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT
      br.*,
      ba.name AS bank_account_name,
      a.name AS target_account_name,
      a.subtype AS target_account_subtype,
      a.is_active AS target_account_active,
      tc.name AS target_tax_code_name
    FROM bank_rules br
    LEFT JOIN bank_accounts ba ON ba.id = br.bank_account_id
    INNER JOIN accounts a ON a.id = br.target_account_id
    LEFT JOIN tax_codes tc ON tc.id = br.target_tax_code_id
    WHERE (? IS NULL OR br.bank_account_id IS NULL OR br.bank_account_id = ?)
    ORDER BY br.rule_order ASC, br.created_at ASC
  `).all(bankAccountId ?? null, bankAccountId ?? null) as (BankRule & { target_account_subtype: string; target_account_active: number })[];

  return rows.map(({ target_account_subtype: subtype, target_account_active: active, ...rule }) => ({
    ...rule, account_refusal: active ? directEntryRefusal({ subtype }) : "The account is inactive.",
  }));
}

/** The accounts and tax code of a rule, refused when it could never record anything with them. */
function checkedTargets(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], data: z.output<typeof bankRuleInputSchema>) {
  const account = sqlite.prepare("SELECT subtype, is_active FROM accounts WHERE id = ?")
    .get(data.targetAccountId) as { subtype: string; is_active: number } | undefined;
  if (!account || !account.is_active) throw new Error("Choose an active account.");
  const refusal = directEntryRefusal(account);
  if (refusal) throw new Error(`Choose another account. ${refusal}`);

  const taxCodeId = data.targetTaxCodeId?.trim() || null;
  if (taxCodeId) {
    const tax = sqlite.prepare("SELECT name, is_active, direction, vat_category FROM tax_codes WHERE id = ?")
      .get(taxCodeId) as { name: string; is_active: number; direction: string; vat_category: string | null } | undefined;
    if (!tax || !tax.is_active) throw new Error("Choose an active tax code.");
    if (isSelfAssessedVatCategory(tax.vat_category)) throw new Error(`Choose another tax code. ${tax.name} belongs on a purchase invoice.`);
    if (data.direction !== "both" && !taxCodeUsableFor(tax, data.direction === "money_in" ? "sales" : "purchases")) {
      throw new Error(`Choose another tax code. ${tax.name} is not for ${data.direction === "money_in" ? "money in" : "money out"}.`);
    }
  }

  const bankAccountId = data.bankAccountId?.trim() || null;
  if (bankAccountId && !sqlite.prepare("SELECT 1 FROM bank_accounts WHERE id = ? AND is_active = 1").get(bankAccountId)) {
    throw new Error("Choose an active bank account.");
  }
  return { taxCodeId, bankAccountId };
}

export function getBankRule(
  businessId: string,
  userId: string,
  ruleId: string,
): BankRule | undefined {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare(`
    SELECT
      br.*,
      ba.name AS bank_account_name,
      a.name AS target_account_name,
      a.subtype AS target_account_subtype,
      a.is_active AS target_account_active,
      tc.name AS target_tax_code_name
    FROM bank_rules br
    LEFT JOIN bank_accounts ba ON ba.id = br.bank_account_id
    INNER JOIN accounts a ON a.id = br.target_account_id
    LEFT JOIN tax_codes tc ON tc.id = br.target_tax_code_id
    WHERE br.id = ?
  `).get(ruleId) as BankRule | undefined;
}

export function createBankRule(
  businessId: string,
  userId: string,
  rawInput: BankRuleInput,
): string {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = bankRuleInputSchema.parse(rawInput);
  const context = getBusinessDb(businessId, userId);
  const id = randomUUID();
  const now = new Date().toISOString();

  const { taxCodeId, bankAccountId } = checkedTargets(context.sqlite, data);

  // Determine rule order if 0
  let order = data.ruleOrder;
  if (order === 0) {
    const maxOrderRow = context.sqlite.prepare(
      "SELECT COALESCE(MAX(rule_order), 0) AS max_order FROM bank_rules"
    ).get() as { max_order: number };
    order = (maxOrderRow.max_order || 0) + 10;
  }

  context.sqlite.prepare(`
    INSERT INTO bank_rules (
      id, name, rule_order, direction, match_field, match_type, match_text,
      bank_account_id, target_account_id, target_tax_code_id, auto_description,
      is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    data.name,
    order,
    data.direction,
    data.matchField,
    data.matchType,
    data.matchText.trim(),
    bankAccountId,
    data.targetAccountId,
    taxCodeId,
    data.autoDescription?.trim() || null,
    data.isActive ? 1 : 0,
    now,
    now,
  );

  recordActivity(businessId, {
    userId,
    action: "created",
    entityType: "bank_rule",
    entityId: id,
    entityNumber: data.name,
    summary: `Created bank rule "${data.name}" (${data.matchField} ${data.matchType} "${data.matchText}")`,
    details: { name: data.name, direction: data.direction, matchField: data.matchField, matchType: data.matchType, matchText: data.matchText },
    sqlite: context.sqlite,
  });

  return id;
}

export function updateBankRule(
  businessId: string,
  userId: string,
  ruleId: string,
  rawInput: BankRuleInput,
): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const data = bankRuleInputSchema.parse(rawInput);
  const context = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();

  const existing = context.sqlite.prepare(
    "SELECT id FROM bank_rules WHERE id = ?"
  ).get(ruleId);
  if (!existing) throw new Error("Bank rule not found.");

  const { taxCodeId, bankAccountId } = checkedTargets(context.sqlite, data);

  context.sqlite.prepare(`
    UPDATE bank_rules SET
      name = ?,
      direction = ?,
      match_field = ?,
      match_type = ?,
      match_text = ?,
      bank_account_id = ?,
      target_account_id = ?,
      target_tax_code_id = ?,
      auto_description = ?,
      is_active = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    data.name,
    data.direction,
    data.matchField,
    data.matchType,
    data.matchText.trim(),
    bankAccountId,
    data.targetAccountId,
    taxCodeId,
    data.autoDescription?.trim() || null,
    data.isActive ? 1 : 0,
    now,
    ruleId,
  );

  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: "bank_rule",
    entityId: ruleId,
    entityNumber: data.name,
    summary: `Updated bank rule "${data.name}"`,
    details: { name: data.name, direction: data.direction, matchField: data.matchField, matchType: data.matchType, matchText: data.matchText },
    sqlite: context.sqlite,
  });
}

export function deleteBankRule(
  businessId: string,
  userId: string,
  ruleId: string,
): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const existing = sqlite.prepare("SELECT name FROM bank_rules WHERE id = ?").get(ruleId) as { name: string } | undefined;
  const result = sqlite.prepare("DELETE FROM bank_rules WHERE id = ?").run(ruleId);
  if (result.changes === 0) throw new Error("Bank rule not found.");

  if (existing) {
    recordActivity(businessId, {
      userId,
      action: "deleted",
      entityType: "bank_rule",
      entityId: ruleId,
      entityNumber: existing.name,
      summary: `Deleted bank rule "${existing.name}"`,
      sqlite,
    });
  }
}

export function toggleBankRuleActive(
  businessId: string,
  userId: string,
  ruleId: string,
  isActive: boolean,
): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const rule = sqlite.prepare("SELECT name FROM bank_rules WHERE id = ?").get(ruleId) as { name: string } | undefined;
  if (!rule) throw new Error("Bank rule not found.");
  sqlite.prepare("UPDATE bank_rules SET is_active = ?, updated_at = ? WHERE id = ?").run(isActive ? 1 : 0, new Date().toISOString(), ruleId);
  recordActivity(businessId, {
    userId, action: "updated", entityType: "bank_rule", entityId: ruleId, entityNumber: rule.name,
    summary: `${isActive ? "Activated" : "Deactivated"} bank rule "${rule.name}"`, sqlite,
  });
}

export function matchRuleAgainstLine(
  rule: BankRule,
  line: {
    description: string;
    reference?: string | null;
    amount_minor: number;
    bank_account_id: string;
  },
): boolean {
  if (!rule.is_active) return false;

  // 1. Bank account filter
  if (rule.bank_account_id && rule.bank_account_id !== line.bank_account_id) {
    return false;
  }

  // 2. Direction check
  const isMoneyIn = line.amount_minor > 0;
  const isMoneyOut = line.amount_minor < 0;
  if (rule.direction === "money_in" && !isMoneyIn) return false;
  if (rule.direction === "money_out" && !isMoneyOut) return false;

  // 3. Text pattern check (case-insensitive)
  const pattern = rule.match_text.trim().toLowerCase();
  if (!pattern) return false;

  const desc = (line.description || "").trim().toLowerCase();
  const ref = (line.reference || "").trim().toLowerCase();

  const testField = (value: string) => {
    switch (rule.match_type) {
      case "exact":
        return value === pattern;
      case "starts_with":
        return value.startsWith(pattern);
      case "contains":
      default:
        return value.includes(pattern);
    }
  };

  switch (rule.match_field) {
    case "description":
      return testField(desc);
    case "reference":
      return testField(ref);
    case "any":
    default:
      return testField(desc) || testField(ref);
  }
}

export function findMatchingBankRule(
  rules: BankRule[],
  line: {
    description: string;
    reference?: string | null;
    amount_minor: number;
    bank_account_id: string;
  },
): BankRule | null {
  for (const rule of rules) {
    if (matchRuleAgainstLine(rule, line)) {
      return rule;
    }
  }
  return null;
}

/**
 * The tax code of a rule set to "No VAT": out of scope, so nothing reaches the
 * VAT return. An exempt or zero-rated code also has 0% but is reported there.
 */
function noVatTaxCodeId(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], direction: "sales" | "purchases"): string {
  const code = sqlite.prepare(`
    SELECT id FROM tax_codes
    WHERE is_active = 1 AND vat_category = 'out_of_scope' AND rate_basis_points = 0 AND direction IN ('both', ?)
    ORDER BY direction = 'both' DESC, id = 'tax-no-vat' DESC, id LIMIT 1
  `).get(direction) as { id: string } | undefined;
  if (!code) throw new Error("There is no active tax code that is out of scope of VAT. Choose a tax code on the rule.");
  return code.id;
}

export function applyBankRule(
  businessId: string,
  userId: string,
  ruleId: string,
  statementLineId: string,
): { transactionId: string } {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const context = getBusinessDb(businessId, userId);
  const rule = getBankRule(businessId, userId, ruleId);
  if (!rule) throw new Error("Bank rule not found.");
  if (!rule.is_active) throw new Error("Bank rule is inactive.");

  const line = context.sqlite.prepare(`
    SELECT bsl.*, ba.name AS bank_account_name, ba.currency_code
    FROM bank_statement_lines bsl
    INNER JOIN bank_accounts ba ON ba.id = bsl.bank_account_id
    WHERE bsl.id = ?
  `).get(statementLineId) as (StatementLineRow & { bank_account_name: string; currency_code: string }) | undefined;

  if (!line) throw new Error("Statement line not found.");
  if (line.match_status !== "unmatched") throw new Error("Statement line is no longer unmatched.");

  if (!matchRuleAgainstLine(rule, line)) {
    throw new Error(`Statement line does not match rule "${rule.name}".`);
  }

  const isMoneyIn = line.amount_minor > 0;
  const autoDesc = rule.auto_description?.trim() || line.description;
  const absAmount = Math.abs(line.amount_minor);
  const formattedAmount = minorToDecimalString(absAmount, line.currency_code);

  const taxCodeId = rule.target_tax_code_id || noVatTaxCodeId(context.sqlite, isMoneyIn ? "sales" : "purchases");

  const transactionId = saveBankTransaction(
    businessId,
    userId,
    {
      bankAccountId: line.bank_account_id,
      date: line.transaction_date,
      taxDate: line.transaction_date,
      type: isMoneyIn ? "money_in" : "money_out",
      reference: line.reference || "",
      description: autoDesc,
      statementLineId: line.id,
      lines: [
        {
          accountId: rule.target_account_id,
          taxCodeId,
          projectId: "",
          description: autoDesc,
          amount: formattedAmount,
        },
      ],
    },
    "post",
  );

  return { transactionId };
}

export type BankRuleRun = {
  appliedCount: number;
  matchedLines: { lineId: string; ruleName: string; transactionId: string }[];
  /** Lines that are probably in the books already, with the number of the entry. */
  leftAlone: { lineId: string; entryNumber: string }[];
  /** Lines that couldn't be recorded, by reason. */
  refused: { reason: string; count: number; ruleNames: string[] }[];
};

/** The open lines of an account that a rule fits, and which of them are probably in the books already. */
function linesOfRules(businessId: string, userId: string, bankAccountId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rules = listBankRules(businessId, userId, bankAccountId).filter((rule) => rule.is_active);
  if (!rules.length) return { lines: [], probable: new Map<string, string>() };
  const open = sqlite.prepare(`
    SELECT id, bank_account_id, transaction_date, description, reference, amount_minor FROM bank_statement_lines
    WHERE bank_account_id = ? AND match_status = 'unmatched'
    ORDER BY transaction_date ASC, created_at ASC, rowid
  `).all(bankAccountId) as Pick<StatementLineRow, "id" | "bank_account_id" | "transaction_date" | "description" | "reference" | "amount_minor">[];
  const lines = open.flatMap((line) => {
    const rule = findMatchingBankRule(rules, line);
    return rule ? [{ line, rule }] : [];
  });
  return { lines, probable: findProbableEntries(sqlite, bankAccountId, lines.map(({ line }) => line)) };
}

/**
 * Records every open line a rule fits. A line that is probably in the books
 * already is left for the person to match: recording it again would count the
 * money, and its VAT, twice.
 */
export function batchApplyBankRules(
  businessId: string,
  userId: string,
  bankAccountId: string,
): BankRuleRun {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const run: BankRuleRun = { appliedCount: 0, matchedLines: [], leftAlone: [], refused: [] };
  // Worked out once, before anything is recorded: what a rule records is no reason to leave the next line alone.
  const { lines, probable } = linesOfRules(businessId, userId, bankAccountId);
  for (const { line, rule } of lines) {
    const entryNumber = probable.get(line.id);
    if (entryNumber) {
      run.leftAlone.push({ lineId: line.id, entryNumber });
      continue;
    }
    try {
      const { transactionId } = applyBankRule(businessId, userId, rule.id, line.id);
      run.matchedLines.push({ lineId: line.id, ruleName: rule.name, transactionId });
    } catch (error) {
      // One line in a closed month doesn't stop the others.
      const reason = actionErrorMessage(error, "The line could not be recorded.");
      const known = run.refused.find((entry) => entry.reason === reason);
      if (!known) run.refused.push({ reason, count: 1, ruleNames: [rule.name] });
      else {
        known.count += 1;
        if (!known.ruleNames.includes(rule.name)) known.ruleNames.push(rule.name);
      }
    }
  }
  run.appliedCount = run.matchedLines.length;
  return run;
}

/** How many lines "Apply rules" would record: without those that are probably in the books already. */
export function getRuleMatchesCount(businessId: string, userId: string, bankAccountId: string): { ruleMatchesCount: number; matchedLineIds: string[] } {
  const { lines, probable } = linesOfRules(businessId, userId, bankAccountId);
  const matchedLineIds = lines.filter(({ line }) => !probable.has(line.id)).map(({ line }) => line.id);
  return { ruleMatchesCount: matchedLineIds.length, matchedLineIds };
}
