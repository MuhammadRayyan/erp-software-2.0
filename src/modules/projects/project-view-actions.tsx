"use client";

import Link from "@/components/ui/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { MoreHorizontal, Pencil } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { deleteProjectAction } from "./actions";
import { FormError } from "@/components/form-error";
import { saveAnswer } from "@/lib/action-result";

export function ProjectViewActions({ businessId, projectId }: { businessId: string; projectId: string }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const canDeleteProject = useActionPermission("delete", "projects");
  async function remove() {
    setPending(true); setError("");
    const result = await saveAnswer(deleteProjectAction(businessId, projectId));
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success("Project deleted");
    router.push(`/b/${businessId}/projects`);
  }
  return <>
    <div className="flex flex-wrap justify-end gap-2">
      <Button press permission={"edit"} asChild variant="secondary"><Link href={`/b/${businessId}/projects/${projectId}/edit`}><Pencil className="size-4" /> Edit</Link></Button>
      {canDeleteProject && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="secondary" size="icon" aria-label="More actions"><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem permission="delete" className="text-danger" onSelect={() => setConfirmDelete(true)}>Delete project</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
    <DialogRoot open={confirmDelete} onOpenChange={setConfirmDelete}><DialogContent><DialogTitle>Delete project?</DialogTitle><DialogDescription>Only a project with no documents, journal lines, notes, or files can be deleted.</DialogDescription>{error && <FormError message={error} />}<div className="mt-5 flex justify-end gap-2"><DialogClose asChild><Button press variant="secondary" disabled={pending}>Cancel</Button></DialogClose><Button permission={"delete"} variant="danger" loading={pending} onClick={remove}>Delete project</Button></div></DialogContent></DialogRoot>
  </>;
}
