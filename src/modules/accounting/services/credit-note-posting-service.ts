import type Database from "better-sqlite3";
import { addMinor } from "../calculations/money";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import type { RateSnapshot } from "@/modules/currency/validation";
import { postTransaction, type JournalLineInput } from "./posting-service";
import { addProjectAmount, addAmount, keptAccountIds, type ProjectAmount } from "./posting-helpers";

type PostedCreditNote = {
  id: string;
  creditNoteNumber: string;
  customerId: string;
  date: string;
  totalMinor: number;
  rate: RateSnapshot;
  baseCarryingAmountReleased: number;
};

type PostedCreditLine = {
  salesAccountId: string;
  taxCodeId: string;
  projectId?: string | null;
  netAmountMinor: number;
  taxAmountMinor: number;
  /** It was on the invoice or the posted note already, so what it uses may be inactive since. */
  kept?: boolean;
};

function buildJournalForCreditNote(
  sqlite: Database.Database,
  note: PostedCreditNote,
  noteLines: PostedCreditLine[]
) {
  const convertedLines = convertDocumentLinesToBase(
    noteLines.map((line) => ({ ...line, grossAmountMinor: line.netAmountMinor + line.taxAmountMinor })),
    note.rate
  ).lines;

  const settings = sqlite
    .prepare(`
      SELECT accounts_receivable_account_id, vat_output_account_id,
        realized_fx_gain_account_id, realized_fx_loss_account_id
      FROM business_accounting_settings WHERE id = 'default'
    `)
    .get() as {
      accounts_receivable_account_id: string;
      vat_output_account_id: string;
      realized_fx_gain_account_id: string | null;
      realized_fx_loss_account_id: string | null;
    } | undefined;

  if (!settings?.accounts_receivable_account_id) {
    throw new Error("Accounts receivable account is not configured.");
  }

  const taxes = sqlite.prepare("SELECT id, sales_tax_account_id FROM tax_codes").all() as {
    id: string;
    sales_tax_account_id: string | null;
  }[];
  const taxById = new Map(taxes.map((row) => [row.id, row]));

  const salesDebits = new Map<string, ProjectAmount>();
  const taxDebits = new Map<string, number>();

  for (const line of convertedLines) {
    if (!line.salesAccountId) {
      throw new Error("Credit note line has no sales account.");
    }
    addProjectAmount(salesDebits, line.salesAccountId, line.projectId ?? null, line.baseNetAmountMinor);
    if (line.baseTaxAmountMinor > 0) {
      const accountId = taxById.get(line.taxCodeId)?.sales_tax_account_id ?? settings.vat_output_account_id;
      if (!accountId) {
        throw new Error("Output VAT account is not configured.");
      }
      addAmount(taxDebits, accountId, line.baseTaxAmountMinor);
    }
  }

  const lines: JournalLineInput[] = [];

  for (const { accountId, projectId, amountMinor: debitMinor } of salesDebits.values()) {
    if (debitMinor > 0) {
      lines.push({
        accountId,
        description: `Sales reversal for ${note.creditNoteNumber}`,
        debitMinor,
        customerId: note.customerId,
        projectId,
        reference: note.creditNoteNumber,
      });
    }
  }

  for (const [accountId, debitMinor] of taxDebits) {
    if (debitMinor > 0) {
      lines.push({
        accountId,
        description: `Output VAT reversal for ${note.creditNoteNumber}`,
        debitMinor,
        customerId: note.customerId,
        reference: note.creditNoteNumber,
      });
    }
  }

  // Sales and VAT reverse at the invoice rate, while AR releases the invoice's
  // remaining carrying amount. Any difference is foreign-exchange, not
  // revenue: book it to realized FX gain/loss so Sales stays accurate.
  const debitTotal = lines.reduce((sum, line) => sum + (line.debitMinor ?? 0), 0);
  const adjustment = note.baseCarryingAmountReleased - debitTotal;
  if (adjustment !== 0) {
    if (!settings.realized_fx_gain_account_id || !settings.realized_fx_loss_account_id) {
      throw new Error("Choose the exchange gain and loss accounts in Settings → Currencies first.");
    }
    if (adjustment > 0) {
      lines.push({
        accountId: settings.realized_fx_loss_account_id,
        description: `FX difference on ${note.creditNoteNumber}`,
        debitMinor: adjustment,
        customerId: note.customerId,
        reference: note.creditNoteNumber,
      });
    } else {
      lines.push({
        accountId: settings.realized_fx_gain_account_id,
        description: `FX difference on ${note.creditNoteNumber}`,
        creditMinor: -adjustment,
        customerId: note.customerId,
        reference: note.creditNoteNumber,
      });
    }
  }

  lines.push({
    accountId: settings.accounts_receivable_account_id,
    description: `Receivable credit for ${note.creditNoteNumber}`,
    creditMinor: note.baseCarryingAmountReleased,
    customerId: note.customerId,
    reference: note.creditNoteNumber,
  });

  return lines;
}

export function postCreditNote(
  sqlite: Database.Database,
  note: PostedCreditNote,
  noteLines: PostedCreditLine[],
  replace = false
) {
  const lineTotal = addMinor(noteLines.map((line) => line.netAmountMinor + line.taxAmountMinor));
  
  if (lineTotal !== note.totalMinor) {
    throw new Error("Credit note total does not match its lines.");
  }

  return postTransaction(sqlite, {
    sourceType: "sales_credit_note",
    sourceId: note.id,
    date: note.date,
    description: `Sales Credit Note ${note.creditNoteNumber}`,
    lines: buildJournalForCreditNote(sqlite, note, noteLines),
    keptAccountIds: keptAccountIds(sqlite, noteLines.map((line) => ({ ...line, accountId: line.salesAccountId }))),
    replace,
  });
}
