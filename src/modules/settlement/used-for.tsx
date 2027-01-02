"use client";

import { deletePostedDocumentAction } from "@/modules/history/actions";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import Link from "@/components/ui/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/status-badge";
import { useActionPermission } from "@/components/permissions-provider";
import { formatDate, formatMoney } from "@/core/format";
import { DetailsSection, DetailsTable } from "@/components/documents/document-details";
import { KEEP_IT } from "@/lib/undo-words";
import { TakeOffButton } from "./take-off-button";
import { saveAnswer } from "@/lib/action-result";

type Side = "customer" | "supplier";
type Kind = "payment" | "note";

const copy = {
  customer: {
    module: "sales" as const,
    documentPath: "sales/invoices",
    refundPath: "sales/refunds",
  },
  supplier: {
    module: "purchases" as const,
    documentPath: "purchases/invoices",
    refundPath: "purchases/refunds",
  },
};

/** Where its money went, on the Details tab: the invoices, each with Remove, and what was paid back. */
export function UsedFor({ businessId, side, kind, sourceNumber, currencyCode, minorUnit, applications, refunds }: {
  businessId: string;
  side: Side;
  kind: Kind;
  sourceNumber: string;
  currencyCode: string;
  minorUnit: number;
  applications: Array<{ allocationId: string; documentId: string; documentNumber: string; /** The supplier's own number. */ theirNumber: string | null; date: string; amountMinor: number; isSource: boolean }>;
  refunds: Array<{ id: string; refundNumber: string; date: string; amountMinor: number; documentStatus: string; reference: string | null; bankAccountName: string }>;
}) {
  const text = copy[side];
  const router = useRouter();
  const canVoid = useActionPermission("delete", text.module);
  const [pending, startTransition] = useTransition();
  const [voidTarget, setVoidTarget] = useState<{ id: string; refundNumber: string } | null>(null);
  const [confirmError, setConfirmError] = useState("");
  const money = (amountMinor: number) => formatMoney(amountMinor, currencyCode, minorUnit);
  const link = "tabular font-medium text-primary hover:underline";

  return (
    <DetailsSection title={DOCUMENT_WORDS.usedFor} hidden={!applications.length && !refunds.length}>
      <DetailsTable className="data-table min-w-table-sm">
        <thead><tr><th>Document</th><th>Date</th><th className="text-right!">Amount</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {applications.map((row) => (
            <tr key={row.allocationId}>
              <td>
                {kind === "note" && (row.isSource ? "Taken off " : "Used on ")}
                <Link className={link} href={`/b/${businessId}/${text.documentPath}/${row.documentId}`}>{row.documentNumber}</Link>
                {row.theirNumber && <span className="text-muted-foreground"> · {row.theirNumber}</span>}
              </td>
              <td>{formatDate(row.date)}</td>
              <td className="money text-right">{money(row.amountMinor)}</td>
              <td className="text-right">
                {!row.isSource && <TakeOffButton businessId={businessId} side={side} kind={kind} allocationId={row.allocationId} sourceNumber={sourceNumber} documentNumber={row.documentNumber} amount={money(row.amountMinor)} />}
              </td>
            </tr>
          ))}
          {refunds.map((row) => (
            <tr key={row.id}>
              <td>
                Refund <Link className={link} href={`/b/${businessId}/${text.refundPath}/${row.id}`}>{row.refundNumber}</Link> · {row.bankAccountName}
                {row.reference ? <span className="text-muted-foreground"> · {row.reference}</span> : null}
                {row.documentStatus !== "posted" ? <span className="ml-2"><StatusBadge status={row.documentStatus} /></span> : null}
              </td>
              <td>{formatDate(row.date)}</td>
              <td className="money text-right">{money(row.amountMinor)}</td>
              <td className="text-right">
                {row.documentStatus === "posted" && canVoid && (
                  <Button press type="button" size="sm" variant="ghost" disabled={pending}
                    onClick={() => { setConfirmError(""); setVoidTarget({ id: row.id, refundNumber: row.refundNumber }); }}>
                    Delete
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </DetailsTable>
      <ConfirmDialog
        open={voidTarget !== null}
        onOpenChange={(next) => { if (!next) setVoidTarget(null); }}
        title={`Delete refund ${voidTarget?.refundNumber ?? ""}?`}
        description={`The amount is unused on ${sourceNumber} again. The refund's history keeps a copy.`}
        confirmLabel="Delete refund"
        cancelLabel={KEEP_IT}
        tone="danger"
        record={voidTarget?.id}
        pending={pending}
        error={confirmError}
        onConfirm={() => {
          const target = voidTarget;
          if (!target) return;
          startTransition(async () => {
            const result = await saveAnswer(deletePostedDocumentAction(businessId, side === "customer" ? "customer_refund" : "supplier_refund", target.id));
            if (result.error) {
              setConfirmError(result.error);
              return;
            }
            setVoidTarget(null);
            toast.success("Refund deleted");
            router.refresh();
          });
        }}
      />
    </DetailsSection>
  );
}
