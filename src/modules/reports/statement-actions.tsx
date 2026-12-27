"use client";

import { useState } from "react";
import { FileText, Mail } from "lucide-react";
import { DateRangeFilter } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { validIsoDate } from "@/core/dates";
import { useAccountFeature } from "@/components/permissions-provider";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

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
