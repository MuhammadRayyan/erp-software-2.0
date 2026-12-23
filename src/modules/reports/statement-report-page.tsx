import { BackLink } from "@/components/back-link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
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
  const field = `${side}Id`;
  const selected = parties.find((party) => party.id === partyId);
  const { currencies } = getCurrencySettings(business.id, userId);
  const pageHref = `/b/${business.id}/reports/${side}-statement`;
  return (
    <div className="page-container">
      <BackLink href={`/b/${business.id}/reports`}>Reports</BackLink>
      <PageHeader title={`${label} statement`} />
      <form className="mb-3 flex flex-wrap items-end gap-3">
        <Label className="space-y-1 text-xs font-normal text-muted-foreground">
          {label}
          <Select
            searchable
            key={selected?.id ?? ""}
            name={field}
            ariaLabel={label}
            defaultValue={selected?.id ?? ""}
            className="mt-1 text-foreground"
            options={[{ value: "", label: `Choose a ${side}…` }, ...parties.map((party) => ({ value: party.id, label: party.name }))]}
          />
        </Label>
        <Label className="space-y-1 text-xs font-normal text-muted-foreground">
          Currency
          <Select
            searchable
            key={`currency-${filters.currency ?? ""}`}
            name="currency"
            ariaLabel="Currency"
            defaultValue={filters.currency ?? ""}
            className="mt-1 text-foreground"
            options={[{ value: "", label: "All currencies" }, ...currencies.map((currency) => ({ value: currency.code, label: `${currency.code} — ${currency.name}` }))]}
          />
        </Label>
        {filters.from && <input type="hidden" name="from" value={filters.from} />}
        {filters.to && <input type="hidden" name="to" value={filters.to} />}
        <Button type="submit" variant="secondary">View statement</Button>
      </form>
      {selected
        ? <PartyStatementPanel key={selected.id} business={business} userId={userId} side={side} partyId={selected.id} pageHref={`${pageHref}?${field}=${selected.id}`} filters={filters} />
        : <EmptyState title={`Choose a ${side}`} description={side === "customer" ? "The statement shows invoices, receipts, credits and the running balance." : "The statement shows bills, payments and the running balance."} />}
    </div>
  );
}
