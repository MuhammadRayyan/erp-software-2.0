"use client";

import Link from "@/components/ui/link";
import { useState } from "react";
import { Ban, MoreHorizontal, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { voidBankTransactionAction, voidBankTransferAction } from "./actions";
import { FormError } from "@/components/form-error";

export function BankingDocumentActions({ businessId, kind, id, number, status }: { businessId: string; kind: "transaction" | "transfer"; id: string; number: string; status: "draft" | "posted" | "void"; journalId?: string | null }) {
  const [confirm, setConfirm] = useState(false); const [pending, setPending] = useState(false); const [error, setError] = useState(""); const router = useRouter();
  const canDelete = useActionPermission("delete");
  const hasMoreActions = status === "posted" && canDelete;
  async function run() { setPending(true); setError(""); const result = kind === "transaction" ? await voidBankTransactionAction(businessId, id) : await voidBankTransferAction(businessId, id); setPending(false); if (result.error) return setError(result.error); setConfirm(false); router.refresh(); toast.success(kind === "transaction" ? "Bank transaction voided." : "Bank transfer voided."); }
  return <><div className="flex flex-wrap gap-2">{kind === "transaction" && status === "draft" && <Button permission={"edit"} asChild><Link href={`/b/${businessId}/banking/transactions/${id}/edit`}><Pencil className="size-4" /> Edit draft</Link></Button>}{hasMoreActions && <DropdownMenu><DropdownMenuTrigger asChild><Button variant="secondary" aria-label="More actions">More <MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={() => setConfirm(true)}><Ban className="size-4" /> Void</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</div><DialogRoot open={confirm} onOpenChange={setConfirm}><DialogContent><DialogTitle>Void {number}?</DialogTitle><DialogDescription>Its amounts are reversed in your books. Items in a completed reconciliation can’t be voided.</DialogDescription>{error && <FormError message={error} />}<div className="mt-5 flex justify-end gap-2"><Button press variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button><Button permission={"delete"} variant="danger" disabled={pending} onClick={run}>Void document</Button></div></DialogContent></DialogRoot></>;
}
