import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { Download, SearchCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { getTaxSettings } from "@/modules/tax/tax-settings-service";
import { listVatPeriods, mayPrepareVat } from "@/modules/tax/vat-period-service";
import { NewVatPeriodForm, VatPeriodActions } from "@/modules/tax/vat-period-controls";
import { vatPeriodBadges } from "@/modules/tax/vat-period-words";
import { validateUaeTrn } from "@/modules/tax/trn-validation";
import { Callout } from "@/components/ui/callout";

export default async function VatPeriodsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "financials");
  const settings = getTaxSettings(businessId, user.id);
  const periods = listVatPeriods(businessId, user.id);
  const trnCheck = validateUaeTrn(settings.trn);
  const mayPrepare = mayPrepareVat(businessId, user.id);
  const today = getBusinessTodayIso();
  return <div className="page-container">
    <PageHeader title="UAE VAT return" badges={<><Badge tone={settings.vatRegistered ? "success" : "neutral"}>{settings.vatRegistered ? "VAT registered" : "Not VAT registered"}</Badge>{!trnCheck.isEmpty && <Badge tone={trnCheck.status === "verified" ? "success" : trnCheck.status === "format_only" ? "warning" : "danger"}>{trnCheck.status === "verified" ? "Valid TRN" : trnCheck.status === "format_only" ? "Check the TRN" : "Invalid TRN"}</Badge>}</>} description="Prepare your return here, then file it on EmaraTax."><Button permission={"export"} asChild variant="secondary"><a href={`/api/businesses/${businessId}/tax/vat/faf`}><Download className="size-4" /> Export FTA Audit File (FAF)</a></Button><Button asChild variant="secondary"><Link href={`/b/${businessId}/tax/vat/review`}><SearchCheck className="size-4" /> VAT data review</Link></Button></PageHeader>
    {!settings.vatRegistered && <Callout tone="info" className="mb-5">An administrator can turn on VAT in <Link className="font-medium underline" href={`/b/${businessId}/settings/tax`}>VAT settings</Link>.</Callout>}
    <div className="data-panel mb-6 overflow-x-auto"><table className="data-table sm:min-w-table-lg"><thead><tr><th>Period</th><th className="max-sm:hidden">Dates</th><th>Due</th><th>Status</th><th className="text-right!">Net VAT</th><th /></tr></thead><tbody>{periods.length ? periods.map((period) => <tr key={period.id}><td className="font-medium"><Link className="text-primary hover:underline" href={`/b/${businessId}/tax/vat/periods/${period.id}`}>{period.period_reference}</Link></td><td className="max-sm:hidden">{formatDate(period.start_date)} – {formatDate(period.end_date)}</td><td>{formatDate(period.filing_due_date)}</td><td><div className="flex items-center gap-2 max-sm:flex-wrap">{vatPeriodBadges(period, today).map((badge) => <Badge key={badge.label} tone={badge.tone}>{badge.label}</Badge>)}{period.needs_review && <Badge tone="warning">Needs review</Badge>}</div></td><td className="money text-right">{formatMoney(period.net_vat_minor, access.business.currency)}</td><td>{mayPrepare && period.can_change && <VatPeriodActions businessId={businessId} variant="row" adjustments={period.adjustment_count} period={{ id: period.id, periodReference: period.period_reference, startDate: period.start_date, endDate: period.end_date, filingDueDate: period.filing_due_date }} />}</td></tr>) : <tr><td colSpan={6} className="py-8 text-center text-muted-foreground">No VAT periods yet.</td></tr>}</tbody></table></div>
    {mayPrepare && <NewVatPeriodForm businessId={businessId} />}
  </div>;
}

