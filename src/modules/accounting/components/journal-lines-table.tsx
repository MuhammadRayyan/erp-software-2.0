import Link from "@/components/ui/link";
import { formatMoney } from "@/core/format";
import { addMinor } from "../calculations/money";

export type JournalTableLine = {
  id: string;
  name: string;
  description: string | null;
  debit_minor: number;
  credit_minor: number;
  project_id: string | null;
  project_code: string | null;
  project_name: string | null;
};

/** The debit and credit lines of a journal entry, in base currency. The project column shows when a line has one. */
export function JournalLinesTable({ businessId, currency, lines }: { businessId: string; currency: string; lines: JournalTableLine[] }) {
  const showProject = lines.some((line) => line.project_id);
  const amount = (minor: number) => (minor ? formatMoney(minor, currency) : "—");
  return (
    <div className="overflow-x-auto">
    <table className="data-table min-w-table-md">
      <thead>
        <tr>
          <th>Account</th>
          <th className="max-sm:hidden">Description</th>
          {showProject && <th>Project</th>}
          <th className="text-right!">Debit</th>
          <th className="text-right!">Credit</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.id}>
            <td className="font-medium">
              {line.name}
              {line.description && <span className="block font-normal text-muted-foreground sm:hidden">{line.description}</span>}
            </td>
            <td className="text-muted-foreground max-sm:hidden">{line.description}</td>
            {showProject && (
              <td>
                {line.project_id ? (
                  <Link href={`/b/${businessId}/projects/${line.project_id}`} className="text-primary hover:underline">{line.project_code} · {line.project_name}</Link>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>
            )}
            <td className="money text-right">{amount(line.debit_minor)}</td>
            <td className="money text-right">{amount(line.credit_minor)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t border-border-strong bg-surface font-semibold">
          <td className="h-11 px-3">Total</td>
          <td className="max-sm:hidden" />
          {showProject && <td />}
          <td className="money h-11 px-3 text-right">{formatMoney(addMinor(lines.map((line) => line.debit_minor)), currency)}</td>
          <td className="money h-11 px-3 text-right">{formatMoney(addMinor(lines.map((line) => line.credit_minor)), currency)}</td>
        </tr>
      </tfoot>
    </table>
    </div>
  );
}
