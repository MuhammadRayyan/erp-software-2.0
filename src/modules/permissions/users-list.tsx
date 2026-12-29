"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { Check, Copy, Plus, Send } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { useApprovalPolicy } from "@/components/permissions-provider";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { copyToClipboard } from "@/lib/clipboard";
import { moduleKeys, type ModuleCapabilities, type ModuleKey } from "@/core/permissions/module-access";
import { capabilitiesForPreset } from "@/core/permissions/permission-presets";
import { inviteBusinessUserAction } from "./actions";
import { ListRowActions } from "@/components/list-row-actions";
import { MemberActionsMenu } from "./member-actions-menu";
import { PermissionEditor, SelectAllClear, StartFromSelect, countEnabledModules, type CopySource } from "./permission-editor";
import { saveAnswer } from "@/lib/action-result";

export type MemberRow = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: "administrator" | "standard";
  requiresApproval: boolean;
  capabilities: ModuleCapabilities;
  current: boolean;
  isOwner: boolean;
  status: "registered" | "invited" | "suspended";
};

export const ROLE_OPTIONS = [
  { value: "standard", label: "Standard user" },
  { value: "administrator", label: "Administrator" },
];

export const APPROVAL_OPTIONS = [
  { value: "rules", label: "Follows the approval rules" },
  { value: "always", label: "Always needs approval" },
];

const STATUS_BADGE = {
  registered: { tone: "success", label: "Active" },
  invited: { tone: "info", label: "Invited" },
  suspended: { tone: "warning", label: "Suspended" },
} as const;

function AddUserDialog({
  businessId,
  allowedModules,
  accountBusinesses,
  copySources,
  emailConnected,
}: {
  businessId: string;
  allowedModules: ModuleKey[];
  accountBusinesses: { id: string; name: string }[];
  copySources: CopySource[];
  emailConnected: boolean;
}) {
  const router = useRouter();
  const modules = moduleKeys.filter((m) => allowedModules.includes(m));
  const defaultCaps = () => capabilitiesForPreset("sales", allowedModules);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"administrator" | "standard">("standard");
  const { approvalsEnabled } = useApprovalPolicy();
  const [alwaysApproval, setAlwaysApproval] = useState(false);
  const [capabilities, setCapabilities] = useState<ModuleCapabilities>(defaultCaps);
  const [extraBusinessIds, setExtraBusinessIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [notSent, setNotSent] = useState(false);
  const [copied, setCopied] = useState(false);
  const otherBusinesses = accountBusinesses.filter((b) => b.id !== businessId);

  function reset() {
    setEmail("");
    setRole("standard");
    setAlwaysApproval(false);
    setCapabilities(defaultCaps());
    setExtraBusinessIds([]);
    setError("");
    setInviteUrl(null);
    setNotSent(false);
    setCopied(false);
  }

  async function submit(sendEmail: boolean) {
    const clean = email.trim().toLowerCase();
    setAttempt((count) => count + 1);
    if (!/^\S+@\S+\.\S+$/.test(clean)) return setError("Enter a valid email address.");
    if (role === "standard" && countEnabledModules(capabilities, modules) === 0) return setError("Turn on at least one module.");
    setPending(true);
    setError("");
    const result = await saveAnswer(inviteBusinessUserAction(businessId, {
      email: clean,
      role,
      modules: role === "standard" ? modules.filter((m) => (capabilities[m]?.length ?? 0) > 0) : [...moduleKeys],
      capabilities: role === "standard" ? capabilities : undefined,
      requiresApproval: role === "standard" ? alwaysApproval : false,
      sendEmail,
      businessIds: extraBusinessIds,
    }));
    setPending(false);
    if (result.error || !result.data) return setError(result.error ?? "Could not add the user.");
    const data = result.data;
    router.refresh();
    // The reply is the same whether or not the email already has an account.
    const emailFailed = Boolean(data.emailDelivery && !data.emailDelivery.success);
    if ((!sendEmail || emailFailed) && data.inviteUrl) {
      setNotSent(emailFailed);
      setInviteUrl(data.inviteUrl);
      if (await copyToClipboard(data.inviteUrl)) setCopied(true);
      return;
    }
    toast.success(`Invite sent to ${clean}`);
    setOpen(false);
    reset();
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <Button onClick={() => setOpen(true)}>
        <Plus className="size-4" /> Add user
      </Button>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogTitle>Add user</DialogTitle>

        {inviteUrl ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm text-muted-foreground">{notSent ? "The email couldn't be sent. Share this link with them." : "Share this link with them."}</p>
            <div className="flex gap-2">
              <Input readOnly value={inviteUrl} className="font-mono text-xs" aria-label="Setup link" />
              <Button
                variant="secondary"
                onClick={async () => {
                  if (await copyToClipboard(inviteUrl)) setCopied(true);
                }}
              >
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />} {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <div className="flex justify-end">
              <Button
                onClick={() => {
                  setOpen(false);
                  reset();
                }}
              >
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Email" htmlFor="add-user-email" required>
                <Input id="add-user-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
              </FormField>
              <FormField label="Role" htmlFor="add-user-role" required>
                <Select
                  id="add-user-role"
                  ariaLabel="Role"
                  value={role}
                  onValueChange={(v) => setRole(v as typeof role)}
                  options={ROLE_OPTIONS}
                />
              </FormField>
            </div>

            {otherBusinesses.length > 0 && (
              <fieldset className="space-y-2">
                <div className="flex items-center justify-between">
                  <legend className="text-sm font-medium text-foreground">Businesses</legend>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      setExtraBusinessIds(extraBusinessIds.length === otherBusinesses.length ? [] : otherBusinesses.map((b) => b.id))
                    }
                  >
                    {extraBusinessIds.length === otherBusinesses.length ? "Only this business" : "All businesses"}
                  </Button>
                </div>
                <div className="max-h-52 divide-y divide-border overflow-y-auto rounded-[8px] border border-border">
                  {accountBusinesses.map((b) => {
                    const current = b.id === businessId;
                    return (
                      <div key={b.id} className="flex items-center gap-2 px-3 py-2">
                        <CheckboxField
                          id={`add-biz-${b.id}`}
                          className="min-w-0 flex-1"
                          checked={current || extraBusinessIds.includes(b.id)}
                          disabled={current}
                          onCheckedChange={(v) =>
                            setExtraBusinessIds((curr) => (v ? [...curr, b.id] : curr.filter((id) => id !== b.id)))
                          }
                          label={<span className="block truncate">{b.name}</span>}
                        />
                        {current && <span className="text-xs text-muted-foreground">This business</span>}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            )}

            {role === "standard" && (
              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <FormField label="Start from" htmlFor="add-user-start">
                    <StartFromSelect
                      id="add-user-start"
                      allowedModules={allowedModules}
                      copySources={copySources}
                      value={capabilities}
                      onApply={setCapabilities}
                    />
                  </FormField>
                  <SelectAllClear modules={modules} onChange={setCapabilities} />
                </div>
                <PermissionEditor value={capabilities} onChange={setCapabilities} modules={modules} />
                {approvalsEnabled && <CheckboxField id="add-user-approval" className="w-fit" checked={alwaysApproval} onCheckedChange={(v) => setAlwaysApproval(v === true)} label="Always needs approval" />}
              </div>
            )}

            {/* Always in sight, with the reason of a refusal: the top of this window is far away from here. */}
            <div className="sticky -bottom-5 -mx-5 -mb-5 space-y-2 border-t border-border bg-surface-raised px-5 py-3">
              <FormError message={error} attempt={attempt} />
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  variant="secondary"
                  disabled={pending}
                  onClick={() => {
                    setOpen(false);
                    reset();
                  }}
                >
                  Cancel
                </Button>
                <Button variant={emailConnected ? "secondary" : "primary"} disabled={emailConnected && pending} loading={!emailConnected && pending} onClick={() => submit(false)}>
                  <Copy className="size-4" /> Create link
                </Button>
                {emailConnected && (
                  <Button loading={pending} onClick={() => submit(true)}>
                    <Send className="size-4" /> Send invite
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </DialogRoot>
  );
}

type UserRow = MemberRow & { id: string };
const roleOf = (row: UserRow) => (row.isOwner ? "Owner" : row.role === "administrator" ? "Administrator" : "Standard user");
const approvalOf = (row: UserRow) => (row.role === "administrator" ? "Not needed" : row.requiresApproval ? "Always" : "By rules");
const userSearchText = (row: UserRow) => `${row.name} ${row.email}`;
const USER_FILTERS: SimpleListFilter<UserRow>[] = [
  { key: "status", label: "Status", all: "All statuses", options: Object.entries(STATUS_BADGE).map(([value, { label }]) => ({ value, label })), matches: (row, value) => row.status === value },
];

export function UsersList({
  businessId,
  rows,
  allowedModules,
  accountBusinesses,
  emailConnected,
}: {
  businessId: string;
  rows: MemberRow[];
  allowedModules: ModuleKey[];
  accountBusinesses: { id: string; name: string }[];
  emailConnected: boolean;
}) {
  const { approvalsEnabled } = useApprovalPolicy();
  const modules = useMemo(() => moduleKeys.filter((m) => allowedModules.includes(m)), [allowedModules]);
  const users = useMemo(() => rows.map((row): UserRow => ({ ...row, id: row.membershipId })), [rows]);
  const copySources: CopySource[] = rows
    .filter((r) => r.role === "standard")
    .map((r) => ({ id: r.userId, name: r.name, capabilities: r.capabilities }));
  const accessOf = useCallback((row: UserRow) => (row.role === "administrator" ? "Everything" : `${countEnabledModules(row.capabilities, modules)} of ${modules.length} modules`), [modules]);
  const hrefOf = useCallback((row: UserRow) => `/b/${businessId}/settings/users/${row.membershipId}`, [businessId]);

  const columns = useMemo(() => {
    type Cell = { row: { original: UserRow } };
    const muted = (text: (row: UserRow) => string) => ({ accessorFn: text, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{text(row)}</span> });
    return [
      {
        accessorKey: "name",
        header: "Name",
        enableHiding: false,
        cell: ({ row: { original: row } }: Cell) => (
          <div className="py-1.5">
            <p className="font-medium text-foreground">
              <Link href={hrefOf(row)} className="text-primary hover:underline">{row.name}</Link>
              {row.current && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
            </p>
            <p className="text-xs text-muted-foreground">{row.email}</p>
          </div>
        ),
      },
      { id: "role", accessorFn: roleOf, header: "Role" },
      { id: "access", header: "Access", ...muted(accessOf) },
      ...(approvalsEnabled ? [{ id: "approval", header: "Approval", ...muted(approvalOf) }] : []),
      { id: "status", accessorFn: (row: UserRow) => STATUS_BADGE[row.status].label, header: "Status", cell: ({ row: { original: row } }: Cell) => <Badge tone={STATUS_BADGE[row.status].tone}>{STATUS_BADGE[row.status].label}</Badge> },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-24 text-right" },
        cell: ({ row: { original: row } }: Cell) => row.current || row.isOwner ? null : (
          <div className="flex items-center justify-end gap-0.5">
            <ListRowActions name={row.name} editHref={hrefOf(row)} />
            <MemberActionsMenu businessId={businessId} member={{ membershipId: row.membershipId, userId: row.userId, name: row.name, email: row.email, status: row.status }} />
          </div>
        ),
      },
    ];
  }, [businessId, accessOf, hrefOf, approvalsEnabled]);

  return (
    <SimpleList
      storageKey="users"
      businessId={businessId}
      rows={users}
      columns={columns}
      noun="users"
      searchText={userSearchText}
      filters={USER_FILTERS}
      csv={[
        { header: "Name", accessorKey: "name" },
        { header: "Email", accessorKey: "email" },
        { header: "Role", accessorFn: roleOf },
        { header: "Access", accessorFn: accessOf },
        ...(approvalsEnabled ? [{ header: "Approval", accessorFn: approvalOf }] : []),
        { header: "Status", accessorFn: (row) => STATUS_BADGE[row.status].label },
      ]}
      rowHref={hrefOf}
      actions={<AddUserDialog businessId={businessId} allowedModules={allowedModules} accountBusinesses={accountBusinesses} copySources={copySources} emailConnected={emailConnected} />}
    />
  );
}
