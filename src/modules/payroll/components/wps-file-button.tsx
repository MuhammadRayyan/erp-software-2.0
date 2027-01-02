"use client";

import { DetourLink } from "@/components/detour-link";
import { useEffect, useState } from "react";
import { AlertTriangle, Download, FileSpreadsheet } from "lucide-react";
import { FormError } from "@/components/form-error";
import { useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { countLabel, formatMoney } from "@/core/format";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { saveWpsCompanyAction } from "../actions/payroll-actions";
import { periodLabel } from "../payroll-periods";
import type { WpsIssue, WpsSifResult } from "../services/wps-service";

type Check = Omit<WpsSifResult, "content">;

/** "WPS file" on a salary payment: checks the bank details of everyone in it, then downloads the file for the bank. */
export function WpsFileButton({ businessId, paymentId }: { businessId: string; paymentId: string }) {
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState("");
  const [reference, setReference] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [failed, setFailed] = useState("");
  const query = new URLSearchParams({ payment: paymentId, ...(period ? { period } : {}), ...(reference.trim() ? { reference: reference.trim() } : {}) }).toString();
  const href = `/api/businesses/${businessId}/payroll/wps?${query}`;

  const [company, setCompany] = useState<Partial<Record<NonNullable<WpsIssue["company"]>, string>>>({});
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState("");
  const [round, setRound] = useState(0);
  // Without the right to post, the numbers are only named.
  const mayEnter = useActionPermission("post");
  const missing = mayEnter && check && !failed ? check.errors.filter((issue) => issue.company) : [];

  useEffect(() => {
    if (!open) return;
    let current = true;
    const params = new URLSearchParams({ payment: paymentId, preview: "1", ...(period ? { period } : {}) });
    fetch(`/api/businesses/${businessId}/payroll/wps?${params}`)
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "The WPS file could not be checked. Try again.");
        if (current) { setCheck(body as Check); setFailed(""); }
      })
      .catch((error) => { if (current) setFailed(actionErrorMessage(error, "The WPS file could not be checked. Try again.")); });
    return () => { current = false; };
  }, [open, businessId, paymentId, period, round]);

  async function saveCompany() {
    setRefused("");
    setSaving(true);
    const result = await saveAnswer(saveWpsCompanyAction(businessId, company));
    setSaving(false);
    if (result.error) return setRefused(result.error);
    setCompany({});
    setRound((current) => current + 1);
  }

  const issues = (list: WpsIssue[]) => (
    <ul className="space-y-1">
      {list.map((issue) => (
        <li key={issue.message}>
          {issue.message}
          {issue.employeeId && <> <DetourLink href={`/b/${businessId}/payroll/employees/${issue.employeeId}/edit`} className="font-medium whitespace-nowrap underline">Open</DetourLink></>}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <Button permission="export" variant="secondary" onClick={() => setOpen(true)}><FileSpreadsheet className="size-4" /> WPS file</Button>
      <DialogRoot open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto" aria-describedby={undefined}>
          <DialogTitle>WPS file</DialogTitle>
          <div className="mt-5 space-y-4">
            {failed && <Callout tone="danger" role="alert">{failed}</Callout>}
            {check && !failed && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  {check.periods.length > 1 && (
                    <FormField label="Month" htmlFor="wps-period">
                      <Select id="wps-period" value={check.period} onValueChange={setPeriod} options={check.periods.map((value) => ({ value, label: periodLabel(value) }))} />
                    </FormField>
                  )}
                  <FormField label="Reference" htmlFor="wps-reference"><Input id="wps-reference" maxLength={35} value={reference} onChange={(event) => setReference(event.target.value)} /></FormField>
                </div>
                <p className="text-sm">
                  {check.period && <span className="text-muted-foreground">{periodLabel(check.period)} · </span>}
                  <span className="font-medium">{countLabel(check.employeeCount, "employee")}</span>
                  <span className="text-muted-foreground"> · </span>
                  <span className="money font-semibold">{formatMoney(check.totalMinor, "AED")}</span>
                </p>
                {missing.length > 0 && (
                  <form className="space-y-4 rounded-lg border border-border p-4" noValidate onSubmit={(event) => { event.preventDefault(); void saveCompany(); }}>
                    <div className="grid gap-4 sm:grid-cols-2">
                      {missing.map(({ company: key }) => (
                        <FormField key={key} label={key === "establishmentId" ? "MOHRE establishment ID" : "Bank routing code"} htmlFor={`wps-${key}`} required info={key === "establishmentId" ? "The company's number at the Ministry of Human Resources, up to 13 digits." : "The 9-digit code of the bank that pays the salaries."}>
                          <Input id={`wps-${key}`} inputMode="numeric" className="tabular" value={company[key!] ?? ""} onChange={(event) => setCompany((current) => ({ ...current, [key!]: event.target.value }))} />
                        </FormField>
                      ))}
                    </div>
                    <FormError message={refused} />
                    <div className="flex justify-end"><Button press type="submit" size="sm" loading={saving}>Save</Button></div>
                  </form>
                )}
                {check.errors.length > missing.length && <Callout tone="danger" icon={AlertTriangle}><p className="mb-1 font-medium">To put right first</p>{issues(check.errors.filter((issue) => !missing.includes(issue)))}</Callout>}
                {check.warnings.length > 0 && <Callout tone="warning">{issues(check.warnings)}</Callout>}
              </>
            )}
          </div>
          <div className="mt-6 flex justify-end gap-2">
            <Button press variant="ghost" onClick={() => setOpen(false)}>Close</Button>
            {check?.valid && !failed
              ? <Button permission="export" asChild><a href={href} download={check.filename}><Download className="size-4" /> Download</a></Button>
              : <Button disabled><Download className="size-4" /> Download</Button>}
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}
