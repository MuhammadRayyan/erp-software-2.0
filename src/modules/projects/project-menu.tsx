"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BarChart3, CircleCheck, FileEdit, FileInput, MoreHorizontal, ReceiptText, RotateCcw, Trash2 } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { deleteProjectAction, setProjectCompletedAction } from "./actions";
import type { ProjectStatus } from "./project-input";

/** The "⋯" of a project, the same in its row and on its page (which has Edit as a button). */
export function ProjectMenu({ businessId, project, onPage = false }: { businessId: string; project: { id: string; code: string; name: string; status: ProjectStatus }; onPage?: boolean }) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const [pending, setPending] = useState(false);
  const canEdit = useActionPermission("edit", "projects");
  const canDelete = useActionPermission("delete", "projects");
  const canSell = useActionPermission("create", "sales");
  const canBuy = useActionPermission("create", "purchases");
  const canReport = useActionPermission("view", "financials");
  if (!canEdit && !canDelete && !canSell && !canBuy && !canReport) return null;
  const done = project.status === "completed" || project.status === "cancelled";

  async function setCompleted(completed: boolean) {
    setPending(true);
    const result = await saveAnswer(setProjectCompletedAction(businessId, project.id, completed));
    setPending(false);
    if (result.error) return void toast.error(result.error);
    toast.success(completed ? "Project completed" : "Project reopened");
    router.refresh();
  }

  const askDelete = () => ask({
    title: `Delete ${project.code} ${project.name}?`,
    description: "Its notes and files go with it. This can't be undone.",
    confirmLabel: "Delete project",
    onConfirm: async () => {
      const result = await saveAnswer(deleteProjectAction(businessId, project.id));
      if (result.error) throw new Error(result.error);
      toast.success("Project deleted");
      if (onPage) router.push(`/b/${businessId}/projects`);
      else router.refresh();
    },
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {onPage
            ? <Button variant="secondary" size="icon" aria-label="More actions"><MoreHorizontal className="size-4" /></Button>
            : <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${project.code}`}><MoreHorizontal className="size-4" /></Button>}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {!onPage && (
            <DropdownMenuItem permission="edit" permissionModule="projects" asChild>
              <DetourLink href={`/b/${businessId}/projects/${project.id}/edit`}><FileEdit className="size-4 text-muted-foreground" /> Edit project</DetourLink>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem permission="create" permissionModule="sales" asChild>
            <DetourLink back="cancel" href={`/b/${businessId}/sales/invoices/new?projectId=${project.id}`}><ReceiptText className="size-4 text-muted-foreground" /> New invoice</DetourLink>
          </DropdownMenuItem>
          <DropdownMenuItem permission="create" permissionModule="purchases" asChild>
            <DetourLink back="cancel" href={`/b/${businessId}/purchases/invoices/new?projectId=${project.id}`}><FileInput className="size-4 text-muted-foreground" /> New purchase invoice</DetourLink>
          </DropdownMenuItem>
          <DropdownMenuItem permission="view" permissionModule="financials" asChild>
            <Link href={`/b/${businessId}/reports/project-profitability?projectId=${project.id}&dateFrom=`}><BarChart3 className="size-4 text-muted-foreground" /> Profitability report</Link>
          </DropdownMenuItem>
          <DropdownMenuItem permission="edit" permissionModule="projects" disabled={pending} onSelect={() => void setCompleted(!done)}>
            {done ? <><RotateCcw className="size-4 text-muted-foreground" /> Reopen</> : <><CircleCheck className="size-4 text-muted-foreground" /> Mark as completed</>}
          </DropdownMenuItem>
          {canDelete && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem permission="delete" permissionModule="projects" className="text-danger focus:text-danger" onSelect={askDelete}><Trash2 className="size-4" /> Delete</DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </>
  );
}
