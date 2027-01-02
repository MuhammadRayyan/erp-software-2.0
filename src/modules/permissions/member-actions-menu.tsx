"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Copy, KeyRound, MoreHorizontal, RotateCcw, Trash2, UserCheck } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { copyToClipboard } from "@/lib/clipboard";
import {
  createInvitationLinkAction,
  createPasswordResetLinkAction,
  removeBusinessUserAction,
  resendInvitationAction,
  sendPasswordResetAction,
  toggleUserSuspensionAction,
} from "./actions";
import { saveAnswer } from "@/lib/action-result";

export type MemberRef = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  status: "registered" | "invited" | "suspended";
};

async function copyLink(url: string, what: string) {
  if (await copyToClipboard(url)) toast.success(`${what} copied`);
  else toast.info(`Copy the ${what.toLowerCase()}`, { description: url, duration: Infinity });
}

/** Sign-in links, suspend/reactivate and remove for one team member. */
export function MemberActionsMenu({
  businessId,
  member,
  trigger,
  onRemoved,
}: {
  businessId: string;
  member: MemberRef;
  trigger?: React.ReactNode;
  onRemoved?: () => void;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const { ask, dialog } = useConfirmDialog();

  async function run<T extends { error?: string }>(fn: () => Promise<T>, onOk: (r: T) => void | Promise<void>) {
    setPending(true);
    try {
      const result = await fn();
      if (result.error) toast.error(result.error);
      else await onOk(result);
    } finally {
      setPending(false);
    }
  }

  const invited = member.status === "invited";
  const suspended = member.status === "suspended";

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {trigger ?? (
            <Button variant="ghost" size="icon" className="size-8" disabled={pending} aria-label={`Actions for ${member.name}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {invited ? (
            <>
              <DropdownMenuItem
                disabled={pending}
                onSelect={() =>
                  run(
                    () => resendInvitationAction(businessId, member.userId),
                    (r) => {
                      const delivery = r.data?.emailDelivery;
                      if (delivery && !delivery.success) {
                        toast.warning("The email couldn't be sent", { description: delivery.error });
                        if (r.data?.inviteUrl) void copyLink(r.data.inviteUrl, "Setup link");
                      } else toast.success(`Invite resent to ${member.email}`);
                      router.refresh();
                    },
                  )
                }
              >
                <RotateCcw className="size-4" /> Resend invite
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={pending}
                onSelect={() =>
                  run(
                    () => createInvitationLinkAction(businessId, member.userId),
                    async (r) => { if (r.data?.inviteUrl) await copyLink(r.data.inviteUrl, "Setup link"); },
                  )
                }
              >
                <Copy className="size-4" /> Copy setup link
              </DropdownMenuItem>
            </>
          ) : (
            <>
              <DropdownMenuItem
                disabled={pending || suspended}
                onSelect={() =>
                  run(
                    () => sendPasswordResetAction(businessId, member.userId),
                    (r) => {
                      const delivery = r.data?.emailDelivery;
                      if (delivery && !delivery.success) {
                        toast.warning("The email couldn't be sent", { description: delivery.error });
                        if (r.data?.resetUrl) void copyLink(r.data.resetUrl, "Reset link");
                      } else toast.success(`Reset link sent to ${member.email}`);
                    },
                  )
                }
              >
                <KeyRound className="size-4" /> Email reset link
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={pending || suspended}
                onSelect={() =>
                  run(
                    () => createPasswordResetLinkAction(businessId, member.userId),
                    async (r) => { if (r.data?.resetUrl) await copyLink(r.data.resetUrl, "Reset link"); },
                  )
                }
              >
                <Copy className="size-4" /> Copy reset link
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={pending}
            onSelect={() =>
              run(
                () => toggleUserSuspensionAction(businessId, member.userId, suspended ? "active" : "suspended"),
                () => {
                  toast.success(suspended ? `${member.name} reactivated` : `${member.name} suspended`);
                  router.refresh();
                },
              )
            }
          >
            {suspended ? <UserCheck className="size-4" /> : <Ban className="size-4" />}
            {suspended ? "Reactivate" : "Suspend"}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={pending}
            className="text-danger focus:text-danger"
            onSelect={() =>
              ask({
                title: `Remove ${member.name}?`,
                description: "They lose access to this business. Their past activity stays in the activity log.",
                confirmLabel: "Remove",
                tone: "danger",
                onConfirm: async () => {
                  const result = await saveAnswer(removeBusinessUserAction(businessId, member.membershipId));
                  if (result.error) throw new Error(result.error);
                  toast.success(`${member.name} removed`);
                  onRemoved?.();
                  router.refresh();
                },
              })
            }
          >
            <Trash2 className="size-4" /> Remove from business
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </>
  );
}
