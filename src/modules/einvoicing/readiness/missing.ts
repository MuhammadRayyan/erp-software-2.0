import type { ReadinessFixTarget, ReadinessIssue } from "./rules";

/**
 * What a document lacks, by the record that has it: one sentence that names
 * everything at once ("The customer's TRN and address are missing."), and the
 * one place to fill it in: a page with two tabs is two places. Used by the invoice form, the draft, the E-invoice
 * tab, the register and the settings.
 */
export type MissingFrom = {
  /** Tells the entries of one list apart. */
  key: string;
  fix: ReadinessIssue["fix"];
  sentences: string[];
  /** The rule of the first detail: the field to start in (ui/fix-href.ts). */
  ruleId: string;
  /** The rules of the details that simply aren't filled in: the E-invoice tab asks for some of a customer's on the spot. */
  empty: string[];
  /** Something is filled in and wrong. */
  wrong: boolean;
  /** A customer without a tax number: he may be a private person, who gets no e-invoice. */
  mayBePrivate: boolean;
};

const WHOSE: Record<ReadinessFixTarget, string> = {
  customer: "The customer's",
  "business-profile": "Your company's",
  "tax-settings": "Your company's",
  "einvoice-settings": "Your company's",
  item: "The item's",
  "tax-code": "The tax code's",
  unit: "The unit's",
  "bank-account": "The bank account's",
  document: "The",
};

const NO_TAX_NUMBER = new Set(["BUYER_ENDPOINT", "BUYER_IDENTIFIER"]);

const listOf = (words: readonly string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** An address of which street and city are both missing is simply not there. */
function words(issues: readonly ReadinessIssue[]): string[] {
  const has = (part: string) => issues.some((issue) => issue.missing && issue.ruleId.endsWith(part));
  const wholeAddress = has("_ADDRESS_LINE") && has("_ADDRESS_CITY");
  const inAddress = (ruleId: string) => /_(ADDRESS_LINE|ADDRESS_CITY|ADDRESS_COUNTRY|EMIRATE|SUBDIVISION)$/.test(ruleId);
  return [...new Set(issues.flatMap((issue) => (!issue.missing ? [] : [wholeAddress && inAddress(issue.ruleId) ? "address" : issue.missing])))];
}

/** One sentence for everything that isn't filled in, then one for each thing that is wrong. */
export function sentencesOf(issues: readonly ReadinessIssue[]): string[] {
  const missing = words(issues);
  const [first] = issues;
  return [
    ...(missing.length ? [`${WHOSE[first.fix.target]} ${listOf(missing)} ${missing.length === 1 ? "is" : "are"} missing.`] : []),
    ...new Set(issues.filter((issue) => !issue.missing).map((issue) => issue.message)),
  ];
}

export function whatIsMissing(issues: readonly ReadinessIssue[]): MissingFrom[] {
  const groups = new Map<string, ReadinessIssue[]>();
  for (const issue of issues) {
    if (issue.severity !== "error") continue;
    const key = `${issue.fix.target}:${issue.fix.id ?? issue.fix.tab ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), issue]);
  }
  return [...groups].map(([key, group]) => ({
    key,
    fix: group[0].fix,
    ruleId: group[0].ruleId,
    sentences: sentencesOf(group),
    empty: group.filter((issue) => issue.missing).map((issue) => issue.ruleId),
    wrong: group.some((issue) => !issue.missing),
    mayBePrivate: group.some((issue) => NO_TAX_NUMBER.has(issue.ruleId) && issue.missing === "TRN"),
  }));
}
