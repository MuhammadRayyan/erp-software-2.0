import { BackLink } from "@/components/back-link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { statementCurrencies } from "./party-statement-service";
import { StatementChoice } from "./statement-actions";
import { PartyStatementPanel } from "./party-statement-panel";

/** Reports → Customer statement and Supplier statement: choose who, then the same statement as on their page. */
export function StatementReportPage({ business, userId, side, parties, partyId, filters }: {
  business: { id: string; name: string; currency: string };
  userId: string;
  side: "customer" | "supplier";
  parties: { id: string; name: string }[];
  partyId?: string;
  filters: { from?: string; to?: string; currency?: string };
}) {
  const label = side === "customer" ? "Customer" : "Supplier";
  const selected = parties.find((party) => party.id === partyId);
  const { currencies } = getCurrencySettings(business.id, userId);
  const theirs = selected ? statementCurrencies(business.id, userId, side, selected.id) : [];
  return (
    <div className="page-container">
      <BackLink href={`/b/${business.id}/reports`}>Reports</BackLink>
      <PageHeader title={`${label} statement`} />
      <StatementChoice
        key={`${selected?.id ?? ""}|${filters.currency ?? ""}`}
        side={side}
        partyId={selected?.id ?? ""}
        currency={filters.currency ?? ""}
        parties={parties.map((party) => ({ value: party.id, label: party.name }))}
        currencies={currencies.filter((currency) => currency.is_active || theirs.includes(currency.code)).map((currency) => ({ value: currency.code, label: `${currency.code} — ${currency.name}` }))}
      />
      {selected
        ? <PartyStatementPanel key={selected.id} business={business} userId={userId} side={side} partyId={selected.id} filters={filters} />
        : <EmptyState title={`Choose a ${side}`} />}
    </div>
  );
}
