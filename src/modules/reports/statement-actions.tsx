"use client";

import { useState } from "react";
import { FileText, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAccountFeature } from "@/components/permissions-provider";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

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
    <div className="flex gap-2 px-4 pb-3 text-[13px] font-medium lg:p-0 print:hidden">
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
