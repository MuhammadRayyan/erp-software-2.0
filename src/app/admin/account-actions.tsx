"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Eye, KeyRound, Mail, MoreHorizontal, PauseCircle, Pencil, PlayCircle } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { copyToClipboard } from "@/lib/clipboard";
import {
  resendAccountInviteAction,
  resetTenantPasswordAction,
  sendAccountPasswordResetAction,
  setAccountReadOnlyAction,
  toggleTenantSuspensionAction,
} from "./actions";

function generatePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*";
  const maxValid = Math.floor(0x100000000 / chars.length) * chars.length;
  const buf = new Uint32Array(1);
  let pwd = "";
  while (pwd.length < 16) {
    crypto.getRandomValues(buf);
    if (buf[0] < maxValid) pwd += chars.charAt(buf[0] % chars.length);
  }
  return pwd;
}

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      disabled={!value}
      onClick={async () => {
        if (await copyToClipboard(value)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }
      }}
    >
      {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      {copied ? "Copied" : label}
    </Button>
  );
}

/** Password field with Generate and Copy, shared by "new account" and "set password". */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  return (
    <FormField label={label} htmlFor={id} required error={error}>
      <div className="flex gap-2">
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" autoComplete="new-password" />
        <Button type="button" variant="secondary" onClick={() => onChange(generatePassword())}>
          <KeyRound className="size-4" /> Generate
        </Button>
        <CopyButton value={value} />
      </div>
    </FormField>
  );
}

/** Shows a sign-in link when the email could not be sent (or for copying in testing). */
export function LinkResultDialog({
  result,
  onClose,
}: {
  result: { title: string; description: string; link: string } | null;
  onClose: () => void;
}) {
  return (
    <DialogRoot open={Boolean(result)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>{result?.title}</DialogTitle>
        <DialogDescription>{result?.description}</DialogDescription>
        <div className="mt-4 flex gap-2">
          <Input readOnly value={result?.link ?? ""} className="font-mono text-xs" aria-label="Link" />
          <CopyButton value={result?.link ?? ""} />
        </div>
        <div className="mt-5 flex justify-end">
          <Button onClick={onClose}>Done</Button>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

function SetPasswordDialog({
  account,
  open,
  onOpenChange,
}: {
  account: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 8) return setError("Use at least 8 characters.");
    setPending(true);
    const result = await resetTenantPasswordAction(account.id, password);
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(`Password set for ${account.name}. They've been signed out everywhere.`);
    setPassword("");
    onOpenChange(false);
    router.refresh();
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        onOpenChange(next);
        if (!next) {
          setPassword("");
          setError("");
        }
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogTitle>Set a password</DialogTitle>
        <DialogDescription>
          Choose a password for {account.name} and share it with them yourself. They&apos;ll be signed out everywhere.
        </DialogDescription>
        <form onSubmit={submit} className="mt-4 space-y-4">
          <PasswordField id="set-password" label="New password" value={password} onChange={(v) => { setPassword(v); setError(""); }} error={error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={pending}>Set password</Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}

export type AccountRef = {
  id: string;
  name: string;
  email: string;
  status: "active" | "suspended";
  invited: boolean;
  /** System v12 account status: read_only is the platform admin's switch. */
  accountStatus: "active" | "trialing" | "read_only";
};

/** Menu for an account: email a sign-in link, set a password, make read-only or active, suspend or reactivate. */
export function AccountActionsMenu({ account, trigger }: { account: AccountRef; trigger?: React.ReactNode }) {
  const router = useRouter();
  const [setPasswordOpen, setSetPasswordOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [linkResult, setLinkResult] = useState<{ title: string; description: string; link: string } | null>(null);
  const [sending, setSending] = useState(false);
  const suspending = account.status === "active";
  const [readOnlyOpen, setReadOnlyOpen] = useState(false);
  const makingReadOnly = account.accountStatus !== "read_only";

  async function switchReadOnly() {
    setPending(true);
    setError("");
    const result = await setAccountReadOnlyAction(account.id, makingReadOnly);
    setPending(false);
    if (result.error) return setError(result.error);
    if (makingReadOnly) toast.success(`${account.name} is read-only.`);
    else if (result.trialEnded) toast.warning("The trial has ended, so the account stays read-only. Set a later last day in Plan.");
    else toast.success(`${account.name} is active.`);
    setReadOnlyOpen(false);
    router.refresh();
  }

  async function sendLink() {
    if (sending) return;
    setSending(true);
    const result = await sendLinkRequest().finally(() => setSending(false));
    if (result.error || !result.data) return toast.error(result.error ?? "Could not send the email.");
    const label = result.data.kind === "invite" || account.invited ? "Invite" : "Reset link";
    if (result.data.emailSent) {
      toast.success(`${label} sent to ${account.email}.`);
    } else {
      setLinkResult({
        title: "Email not sent",
        description: `${result.data.emailError ?? "Platform email isn't working."} Copy this link and send it to ${account.name} yourself.`,
        link: result.data.link,
      });
    }
  }

  function sendLinkRequest(): Promise<{ error?: string; data?: { emailSent: boolean; emailError?: string; link: string; kind?: string } }> {
    return account.invited
      ? resendAccountInviteAction(account.id)
      : sendAccountPasswordResetAction(account.id);
  }

  async function toggle() {
    setPending(true);
    setError("");
    const result = await toggleTenantSuspensionAction(account.id, suspending ? "suspended" : "active");
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(suspending ? `${account.name} suspended.` : `${account.name} reactivated.`);
    setConfirmOpen(false);
    router.refresh();
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {trigger ?? (
            <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${account.name}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={sendLink} disabled={account.status === "suspended" || sending}>
            <Mail className="size-4" /> {account.invited ? "Resend invite" : "Email reset link"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSetPasswordOpen(true)}>
            <KeyRound className="size-4" /> Set a password
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setReadOnlyOpen(true)}>
            {makingReadOnly ? <Eye className="size-4" /> : <Pencil className="size-4" />}
            {makingReadOnly ? "Make read-only" : "Make active"}
          </DropdownMenuItem>
          <DropdownMenuItem
            className={suspending ? "text-danger focus:text-danger" : undefined}
            onSelect={() => setConfirmOpen(true)}
          >
            {suspending ? <PauseCircle className="size-4" /> : <PlayCircle className="size-4" />}
            {suspending ? "Suspend" : "Reactivate"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <SetPasswordDialog account={account} open={setPasswordOpen} onOpenChange={setSetPasswordOpen} />
      <ConfirmDialog
        open={readOnlyOpen}
        onOpenChange={(next) => {
          if (!pending) {
            setReadOnlyOpen(next);
            setError("");
          }
        }}
        title={makingReadOnly ? `Make ${account.name} read-only?` : `Make ${account.name} active?`}
        description={
          makingReadOnly
            ? "They and their team can still open their businesses, run reports and download PDFs and backups, but can't change anything."
            : "They and their team can make changes again."
        }
        confirmLabel={makingReadOnly ? "Make read-only" : "Make active"}
        tone="primary"
        pending={pending}
        error={error}
        onConfirm={switchReadOnly}
      />
      <LinkResultDialog result={linkResult} onClose={() => setLinkResult(null)} />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(next) => {
          if (!pending) {
            setConfirmOpen(next);
            setError("");
          }
        }}
        title={suspending ? `Suspend ${account.name}?` : `Reactivate ${account.name}?`}
        description={
          suspending
            ? "They're signed out, and their team can't open any of this account's businesses until you reactivate it. No data is deleted."
            : "They and their team can sign in and use their businesses again."
        }
        confirmLabel={suspending ? "Suspend account" : "Reactivate"}
        tone={suspending ? "danger" : "primary"}
        pending={pending}
        error={error}
        onConfirm={toggle}
      />
    </>
  );
}
