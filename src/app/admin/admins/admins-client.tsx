"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, MoreHorizontal, Plus, ShieldOff } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ListTableCard } from "@/components/ui/data-table";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import type { PlatformAdminRow } from "@/core/admin/platform-admin-service";
import { LinkResultDialog } from "../account-actions";
import { addPlatformAdminAction, removePlatformAdminAction, resendPlatformAdminInviteAction } from "../actions";

function AddAdminDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [linkResult, setLinkResult] = useState<{ title: string; description: string; link: string } | null>(null);

  function close() {
    setName("");
    setEmail("");
    setError("");
    onOpenChange(false);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) return setError("Enter their name.");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a valid email address.");
    setPending(true);
    setError("");
    const result = await addPlatformAdminAction({ name: name.trim(), email: email.trim() });
    setPending(false);
    if (result.error || !result.data) return setError(result.error ?? "Could not add the admin.");
    const data = result.data;
    close();
    router.refresh();
    if (data.promoted && !data.link) return toast.success(`${email.trim()} is now a platform admin.`);
    if (!data.emailSent && data.link) {
      return setLinkResult({
        title: "Admin added, email not sent",
        description: `${data.emailError ?? "Platform email isn't working."} Copy this link and send it to them so they can set their password.`,
        link: data.link,
      });
    }
    toast.success(`Invite sent to ${email.trim()}.`);
  }

  return (
    <>
      <DialogRoot open={open} onOpenChange={(next) => !pending && (next ? onOpenChange(true) : close())}>
        <DialogContent className="max-w-md">
          <DialogTitle>Add platform admin</DialogTitle>
          <form onSubmit={submit} noValidate className="mt-4 space-y-4">
            {error && <FormError message={error} />}
            <FormField label="Name" htmlFor="admin-name" required>
              <Input id="admin-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
            </FormField>
            <FormField label="Email" htmlFor="admin-email" required>
              <Input id="admin-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </FormField>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={pending} onClick={close}>Cancel</Button>
              <Button type="submit" loading={pending}>Add admin</Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
      <LinkResultDialog result={linkResult} onClose={() => setLinkResult(null)} />
    </>
  );
}

export function AdminsClient({ admins, currentUserId }: { admins: PlatformAdminRow[]; currentUserId: string }) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<PlatformAdminRow | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [linkResult, setLinkResult] = useState<{ title: string; description: string; link: string } | null>(null);

  async function resend(a: PlatformAdminRow) {
    const result = await resendPlatformAdminInviteAction(a.id);
    if (result.error || !result.data) return toast.error(result.error ?? "Could not send the invite.");
    if (result.data.emailSent) return toast.success(`Invite sent to ${a.email}.`);
    setLinkResult({
      title: "Email not sent",
      description: `${result.data.emailError ?? "Platform email isn't working."} Copy this link and send it to ${a.name} yourself.`,
      link: result.data.link,
    });
  }

  async function remove() {
    if (!removing) return;
    setPending(true);
    setError("");
    const result = await removePlatformAdminAction(removing.id);
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(`${removing.name} is no longer a platform admin.`);
    setRemoving(null);
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button onClick={() => setAddOpen(true)}>
          <Plus className="size-4" /> Add admin
        </Button>
      </div>
      <ListTableCard>
        <div className="overflow-x-auto">
          <table className="data-table min-w-table-md">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th className="col-numeric">Own businesses</th>
                <th className="w-12" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {admins.map((a) => (
                <tr key={a.id}>
                  <td className="py-2">
                    <p className="font-medium text-foreground">
                      {a.name}
                      {a.id === currentUserId && <span className="ml-2 text-xs font-normal text-muted-foreground">You</span>}
                    </p>
                    <p className="text-xs text-muted-foreground">{a.email}</p>
                  </td>
                  <td>
                    <Badge tone={a.invited ? "info" : "success"}>{a.invited ? "Invited" : "Active"}</Badge>
                  </td>
                  <td className="col-numeric">{a.ownedBusinesses}</td>
                  <td>
                    {a.id !== currentUserId && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${a.name}`}>
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          {a.invited && (
                            <>
                              <DropdownMenuItem onSelect={() => resend(a)}>
                                <Mail className="size-4" /> Resend invite
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                            </>
                          )}
                          <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setRemoving(a)}>
                            <ShieldOff className="size-4" /> Remove admin access
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ListTableCard>

      <AddAdminDialog open={addOpen} onOpenChange={setAddOpen} />
      <LinkResultDialog result={linkResult} onClose={() => setLinkResult(null)} />
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(next) => {
          if (!next && !pending) {
            setRemoving(null);
            setError("");
          }
        }}
        title={`Remove ${removing?.name ?? ""}?`}
        description="They're signed out and lose access to the platform admin area. Their own businesses aren't affected."
        confirmLabel="Remove access"
        tone="danger"
        pending={pending}
        error={error}
        onConfirm={remove}
      />
    </div>
  );
}
