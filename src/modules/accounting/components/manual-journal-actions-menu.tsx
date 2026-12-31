"use client";

import { deletePostedDocumentAction } from "@/modules/history/actions";
import { DELETE_POSTED_TEXT } from "@/modules/history/deletable";
import { DetourLink } from "@/components/detour-link";
import { useRef, useState } from "react";
import { VoidDayText } from "@/modules/history/void-day-text";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { ListRowActions } from "@/components/list-row-actions";
import { useActionPermission, useMayEditDocument } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { deleteManualJournalAction, postManualJournalAction } from "../manual-journal-actions";
import type { ManualJournalStatus } from "../manual-journal-input";
import { saveAnswer } from "@/lib/action-result";

/** Edit, post, duplicate, void and delete of a journal entry made by hand: icons in the list, buttons on its page. */
export function ManualJournalActions({ businessId, journalId, number, status, variant }: {
  businessId: string;
  journalId: string;
  number: string;
  status: ManualJournalStatus;
  variant: "row" | "page";
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<"posted" | "delete" | null>(null);
  const day = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const canDuplicate = useActionPermission("create");
  const canDelete = useActionPermission("delete");
  const canPost = useActionPermission("post");
  const listHref = `/b/${businessId}/accounting/journal`;
  const canEdit = useMayEditDocument()(status, "accounting", journalId) && status !== "void";

  async function run() {
    setPending(true);
    setError("");
    const result = confirm === "posted" ? await saveAnswer(deletePostedDocumentAction(businessId, "manual_journal", journalId, { day: day.current })) : await saveAnswer(deleteManualJournalAction(businessId, journalId));
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(confirm === "posted" ? ("done" in result && typeof result.done === "string" ? result.done : "Journal entry deleted") : "Draft deleted");
    if (variant === "page") router.push(listHref);
    else router.refresh();
    setConfirm(null);
  }

  async function post() {
    const result = await saveAnswer(postManualJournalAction(businessId, journalId));
    if (result.error) return void toast.error(result.error);
    toast.success("Journal entry posted");
    router.refresh();
  }

  const hasMenu = canDuplicate || (canDelete && status === "posted") || (canPost && status === "draft" && variant === "row") || (canDelete && status === "draft" && variant === "page");
  const menu = hasMenu ? (
    <>
      {variant === "row" && status === "draft" && (
        <DropdownMenuItem permission="post" onSelect={() => void post()}><CheckCircle2 className="size-4" /> Post</DropdownMenuItem>
      )}
      <DropdownMenuItem permission="create" asChild>
        <DetourLink back="cancel" href={`${listHref}/new?from=${journalId}`}><Copy className="size-4" /> Duplicate</DetourLink>
      </DropdownMenuItem>
      {status === "posted" && (
        <DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={() => setConfirm("posted")}><Trash2 className="size-4" /> Delete</DropdownMenuItem>
      )}
      {variant === "page" && status === "draft" && (
        <DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={() => setConfirm("delete")}><Trash2 className="size-4" /> Delete draft</DropdownMenuItem>
      )}
    </>
  ) : null;

  return (
    <>
      {variant === "row" ? (
        <ListRowActions
          name={number}
          editHref={`${listHref}/${journalId}/edit`}
          canEdit={canEdit}
          onDelete={() => setConfirm("delete")}
          canDelete={status === "draft"}
          deletePermission="delete"
          menu={menu}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {canEdit && (
            <Button permission="edit" variant={status === "draft" ? "secondary" : "primary"} asChild>
              <DetourLink href={`${listHref}/${journalId}/edit`}><Pencil className="size-4" /> Edit</DetourLink>
            </Button>
          )}
          {status === "draft" && <PostDocumentButton label="Post" success="Journal entry posted" action={() => postManualJournalAction(businessId, journalId)} />}
          {menu && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" aria-label="More actions">More <MoreHorizontal className="size-4" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => { if (!open) { setConfirm(null); setError(""); } }}
        title={`Delete ${number}?`}
        description={confirm === "posted" ? undefined : "The draft is deleted for good."}
        confirmLabel="Delete"
        pending={pending}
        error={error}
        onConfirm={run}
      >
        {confirm === "posted" && <VoidDayText businessId={businessId} type="manual_journal" id={journalId} text={DELETE_POSTED_TEXT} dayRef={day} deletes />}
      </ConfirmDialog>
    </>
  );
}
