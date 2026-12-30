"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DetourLink } from "@/components/detour-link";
import { useActionPermission, useMayOpen } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import type { Detour } from "@/lib/way-back";
import { privatePersonAction } from "@/modules/einvoicing/actions";
import type { MissingFrom } from "@/modules/einvoicing/readiness/missing";
import { FIX_ACTION, fixHref } from "./fix-href";

export type EInvoiceSource = { type: "sales_invoice" | "sales_credit_note"; id: string };

const LINK = "font-medium text-primary hover:underline";

/** Beside a missing TRN: a private person gets no e-invoice, so nothing is missing any more. */
function PrivatePerson({ businessId, customerId, source, onDone, asButton }: { businessId: string; customerId: string; source: EInvoiceSource | null; onDone?: () => void; asButton?: boolean }) {
  const router = useRouter();
  const mayEdit = useActionPermission("edit", "sales");
  const [pending, setPending] = useState(false);
  if (!mayEdit) return null;
  async function set() {
    setPending(true);
    const result = await saveAnswer(privatePersonAction(businessId, customerId, source));
    setPending(false);
    if (result.error) return void toast.error(result.error);
    toast.success(result.message ?? "");
    if (onDone) onDone();
    else router.refresh();
  }
  return asButton
    ? <Button press size="sm" variant="secondary" loading={pending} onClick={set}>Private person</Button>
    : <button type="button" disabled={pending} onClick={set} className={LINK}>Private person</button>;
}

/** What an e-invoice lacks as running text, each with its link ("The customer's TRN and address are missing. Edit customer"). */
export function MissingDetailsLine({ businessId, missing, editHref = "", back = "save", source = null, onPrivate, label = "E-invoice: ", className }: {
  businessId: string;
  missing: MissingFrom[];
  /** The document itself; "" where one stands on its form. */
  editHref?: string;
  back?: Detour;
  source?: EInvoiceSource | null;
  onPrivate?: () => void;
  label?: string;
  className?: string;
}) {
  const mayOpen = useMayOpen();
  if (!missing.length) return null;
  return (
    <p role="status" className={cn("text-xs text-muted-foreground", className)}>
      {label}
      {missing.map(({ fix, ruleId, sentences, mayBePrivate }, index) => {
        const href = fixHref(businessId, fix, editHref, ruleId);
        return (
          <span key={`${fix.target}:${fix.id ?? ""}`} className={index ? "block" : undefined}>
            {sentences.join(" ")}{" "}
            {href && mayOpen(href) ? <><DetourLink back={back} href={href} className={LINK}>{FIX_ACTION[fix.target]}</DetourLink>{" "}</> : null}
            {mayBePrivate && fix.id ? <>{"· "}<PrivatePerson businessId={businessId} customerId={fix.id} source={source} onDone={onPrivate} />{" "}</> : null}
          </span>
        );
      })}
    </p>
  );
}

/** The same on the E-invoice tab: one row for each record, with its button. */
export function MissingDetailsList({ businessId, missing, editHref, source }: { businessId: string; missing: MissingFrom[]; editHref: string; source: EInvoiceSource }) {
  const mayOpen = useMayOpen();
  return (
    <ul className="divide-y divide-border">
      {missing.map(({ fix, ruleId, sentences, mayBePrivate }) => {
        const href = fixHref(businessId, fix, editHref, ruleId);
        return (
          <li key={`${fix.target}:${fix.id ?? ""}`} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0 flex-1 text-sm">
              {sentences.map((sentence) => <p key={sentence}>{sentence}</p>)}
              {mayBePrivate && <p className="text-xs text-muted-foreground">Not registered for VAT? The TIN is enough.</p>}
            </div>
            <div className="flex gap-2">
              {mayBePrivate && fix.id && <PrivatePerson businessId={businessId} customerId={fix.id} source={source} asButton />}
              {/* The document itself is posted by now, so changing it takes the right to post too. */}
              {mayOpen(href) && (
                <Button asChild size="sm" variant="secondary" permission={fix.target === "document" ? ["edit", "post"] : undefined}>
                  <DetourLink href={href}>{FIX_ACTION[fix.target]}</DetourLink>
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
