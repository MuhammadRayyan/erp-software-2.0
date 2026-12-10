import { NextResponse } from "next/server";
import { actionErrorMessage } from "@/lib/action-result";
import { requireApiAuth } from "@/core/auth/api-auth";
import { formatPartyAddress } from "@/modules/shared/party-identity";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { renderStatementPdf } from "@/modules/document-templates/template-registry";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { getCustomer } from "@/modules/customers/customer-service";
import { getCustomerStatement, getCustomerAging } from "@/modules/reports/customer-statement-service";
import { statementAgings, statementCompanyName, statementPdfFigures, statementTotalsByCurrency } from "@/modules/reports/statement-summary";
import type { StatementTemplateData } from "@/modules/document-templates/react-pdf/statement-template";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ businessId: string; customerId: string }> }) {
  const { businessId, customerId } = await params;
  
  // Checking access using sales module since statements relate to receivables
  const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "sales", action: "export" });
  if (authError || !session || !access) return authError;
  
  const customer = getCustomer(businessId, session.user.id, customerId);
  if (!customer) return NextResponse.json({ error: "Customer not found" }, { status: 404 });

  const url = new URL(request.url);
  const from = url.searchParams.get("from") || undefined;
  const to = url.searchParams.get("to") || undefined;
  const currency = url.searchParams.get("currency") || undefined;
  
  const rows = getCustomerStatement(businessId, session.user.id, customerId, {
    fromDate: from,
    toDate: to,
    currencyCode: currency,
  });

  const asOfDate = to || getBusinessTodayIso();
  // One total and one aging per currency: amounts in different currencies are never added.
  const totals = statementTotalsByCurrency(rows);
  const agings = statementAgings(totals, (code) => getCustomerAging(businessId, session.user.id, customerId, asOfDate, code), currency);

  const periodLabel = from && to
    ? `${formatDate(from)} – ${formatDate(to)}`
    : from
      ? `From ${formatDate(from)}`
      : to
        ? `Up to ${formatDate(to)}`
        : `All time (as of ${formatDate(asOfDate)})`;

  try {
    const profile = getBusinessProfile(businessId, session.user.id);
    const data: StatementTemplateData = {
      companyName: statementCompanyName(profile, access.business.name),
      // The business profile logo, used when the template has no logo of its own.
      logoUrl: profile.logoUrl || undefined,
      customerName: customer.name,
      customerAddress: formatPartyAddress(customer) || undefined,
      customerTrn: customer.trn || undefined,
      statementDate: formatDate(asOfDate),
      fromDate: from ? formatDate(from) : undefined,
      toDate: to ? formatDate(to) : undefined,
      periodLabel,
      lines: rows.map((row) => ({
        date: formatDate(row.date),
        type: journalSourceLabel(row.source_type),
        reference: row.reference || row.entry_number,
        description: row.description,
        debit: row.debit_minor ? formatMoney(row.debit_minor, row.currency_code) : "",
        credit: row.credit_minor ? formatMoney(row.credit_minor, row.currency_code) : "",
        balance: formatMoney(row.balanceMinor, row.currency_code),
      })),
      ...statementPdfFigures(totals, agings),
    };

    const pdf = await renderStatementPdf(businessId, session.user.id, data);
    
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="Statement-${customer.name.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "PDF generation failed") }, { status: 500 });
  }
}
