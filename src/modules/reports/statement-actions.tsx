"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FileText, Mail } from "lucide-react";
import { DateRangeFilter } from "@/components/list-toolbar";
import { ReportFilter } from "@/components/reports/report-filter-bar";
import { Button } from "@/components/ui/button";
import { Select, type SelectOption } from "@/components/ui/select";
import { validIsoDate } from "@/core/dates";
import { useAccountFeature } from "@/components/permissions-provider";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { DocumentEmailDialog } from "@/modules/email/email-compose-lazy";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

/** The period of a statement, kept in the page's address (`from`, `to`). */
export function StatementPeriodFilter() {
  const { fromDate, toDate, setFilter } = useUrlListState({ server: true });
  return (
    <DateRangeFilter
      // A date that doesn't exist is left out of the statement, so it isn't shown as chosen either.
      fromDate={validIsoDate(fromDate) ?? ""}
      toDate={validIsoDate(toDate) ?? ""}
      onFromChange={(value) => setFilter("from", value)}
      onToChange={(value) => setFilter("to", value)}
      fromAriaLabel="Period from"
      toAriaLabel="Period to"
      presets="until today"
    />
  );
}

/** Whose statement, and in which currency: shown as soon as it is chosen. */
export function StatementChoice({ side, partyId, currency, parties, currencies }: { side: "customer" | "supplier"; partyId: string; currency: string; parties: SelectOption[]; currencies: SelectOption[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams();
  const label = side === "customer" ? "Customer" : "Supplier";
  const show = (name: string, value: string) => {
    const next = new URLSearchParams(query);
    if (value) next.set(name, value);
    else next.delete(name);
    router.push(`${pathname}?${next}`, { scroll: false });
  };
  return (
    <div className="report-filters mb-3 flex flex-wrap items-end gap-3">
      <ReportFilter label={label}>
        <Select searchable ariaLabel={label} value={partyId} onValueChange={(value) => show(`${side}Id`, value)} className="mt-1 min-w-52 text-foreground" options={[{ value: "", label: `Choose a ${side}` }, ...parties]} />
      </ReportFilter>
      {(currencies.length > 1 || currency) && <ReportFilter label="Currency">
        <Select searchable ariaLabel="Currency" value={currency} onValueChange={(value) => show("currency", value)} className="mt-1 text-foreground" options={[{ value: "", label: "All currencies" }, ...currencies]} />
      </ReportFilter>}
    </div>
  );
}

/** Email and PDF of a statement, for the period and currency on screen. */
export function StatementActions({ businessId, documentType, partyId, period, pdfHref, emailDefaults }: {
  businessId: string;
  documentType: string;
  partyId: string;
  period: { from?: string; to?: string; currency?: string };
  pdfHref: string;
  emailDefaults: DocumentEmailDefaults;
}) {
  const [emailOpen, setEmailOpen] = useState(false);
  const canEmail = useAccountFeature("email.send_documents");
  return (
    <div className="ml-auto flex gap-2 text-[13px] font-medium print:hidden">
      {canEmail && (
        <Button variant="secondary" size="sm" onClick={() => setEmailOpen(true)}>
          <Mail className="size-4" /> Email
        </Button>
      )}
      <Button asChild variant="secondary" size="sm">
        <a href={pdfHref} target="_blank" rel="noreferrer">
          <FileText className="size-4" /> PDF
        </a>
      </Button>
      <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentType={documentType}
        documentId={partyId}
        documentNumber="Statement"
        defaults={emailDefaults}
        statement={period}
      />
    </div>
  );
}
