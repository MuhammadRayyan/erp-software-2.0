"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { Check, Copy, Plus, Send } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { ListTableCard } from "@/components/ui/data-table";
import { useColumns, type PlainColumn } from "@/components/columns-dropdown";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ListToolbar, SearchInput } from "@/components/list-toolbar";
import { copyToClipboard } from "@/lib/clipboard";
import { moduleKeys, type ModuleCapabilities, type ModuleKey } from "@/core/permissions/module-access";
import { capabilitiesForPreset } from "@/core/permissions/permission-presets";
import { inviteBusinessUserAction } from "./actions";
import { ListRowActions } from "@/components/list-row-actions";
import { MemberActionsMenu } from "./member-actions-menu";
import { PermissionEditor, SelectAllClear, StartFromSelect, countEnabledModules, type CopySource } from "./permission-editor";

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
}: {
  businessId: string;
  allowedModules: ModuleKey[];
  accountBusinesses: { id: string; name: string }[];
  copySources: CopySource[];
}) {
  const router = useRouter();
  const modules = moduleKeys.filter((m) => allowedModules.includes(m));
  const defaultCaps = () => capabilitiesForPreset("sales", allowedModules);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"administrator" | "standard">("standard");
  const [alwaysApproval, setAlwaysApproval] = useState(false);
  const [capabilities, setCapabilities] = useState<ModuleCapabilities>(defaultCaps);
  const [extraBusinessIds, setExtraBusinessIds] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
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
    setCopied(false);
  }

  async function submit(sendEmail: boolean) {
    const clean = email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(clean)) return setError("Enter a valid email address.");
    if (role === "standard" && countEnabledModules(capabilities, modules) === 0) return setError("Turn on at least one module.");
    setPending(true);
    setError("");
    const result = await inviteBusinessUserAction(businessId, {
      email: clean,
      role,
      modules: role === "standard" ? modules.filter((m) => (capabilities[m]?.length ?? 0) > 0) : [...moduleKeys],
      capabilities: role === "standard" ? capabilities : undefined,
      requiresApproval: role === "standard" ? alwaysApproval : false,
      sendEmail,
      businessIds: extraBusinessIds,
    });
    setPending(false);
    if (result.error || !result.data) return setError(result.error ?? "Could not add the user.");
    const data = result.data;
    router.refresh();
    // The reply is the same whether or not the email already has an account.
    const emailFailed = Boolean(data.emailDelivery && !data.emailDelivery.success);
    if (!sendEmail && data.inviteUrl) {
      setInviteUrl(data.inviteUrl);
      if (await copyToClipboard(data.inviteUrl)) setCopied(true);
      return;
    }
    if (emailFailed) toast.error(`Couldn't email the invite: ${data.emailDelivery?.error || "email isn't set up"}.`);
    else toast.success(`Invite sent to ${clean}`);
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
            <p className="text-sm text-muted-foreground">Share this link with them.</p>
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
            {error && <FormError message={error} />}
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
                <div className="divide-y divide-border rounded-[8px] border border-border">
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
                      onApply={setCapabilities}
                    />
                  </FormField>
                  <SelectAllClear modules={modules} onChange={setCapabilities} />
                </div>
                <PermissionEditor value={capabilities} onChange={setCapabilities} modules={modules} />
                <CheckboxField id="add-user-approval" className="w-fit" checked={alwaysApproval} onCheckedChange={(v) => setAlwaysApproval(v === true)} label="Always needs approval" />
              </div>
            )}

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
              <Button variant="secondary" disabled={pending} onClick={() => submit(false)}>
                <Copy className="size-4" /> Create link
              </Button>
              <Button loading={pending} onClick={() => submit(true)}>
                <Send className="size-4" /> Send invite
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </DialogRoot>
  );
}

export function UsersList({
  businessId,
  rows,
  allowedModules,
  accountBusinesses,
}: {
  businessId: string;
  rows: MemberRow[];
  allowedModules: ModuleKey[];
  accountBusinesses: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const modules = useMemo(() => moduleKeys.filter((m) => allowedModules.includes(m)), [allowedModules]);
  const copySources: CopySource[] = rows
    .filter((r) => r.role === "standard")
    .map((r) => ({ id: r.userId, name: r.name, capabilities: r.capabilities }));
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => !q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q));
  }, [rows, query]);

  const columns = useMemo<PlainColumn<MemberRow>[]>(() => [
    {
      id: "name",
      header: "Name",
      enableHiding: false,
      className: "py-2",
      cell: (row) => {
        const href = `/b/${businessId}/settings/users/${row.membershipId}`;
        return (
          <>
            <p className="font-medium text-foreground">
              <Link href={href} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                {row.name}
              </Link>
              {row.current && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
            </p>
            <p className="text-xs text-muted-foreground">{row.email}</p>
          </>
        );
      },
    },
    { id: "role", header: "Role", cell: (row) => (row.isOwner ? "Owner" : row.role === "administrator" ? "Administrator" : "Standard user") },
    {
      id: "access",
      header: "Access",
      className: "text-muted-foreground",
      cell: (row) => (row.role === "administrator" ? "Everything" : `${countEnabledModules(row.capabilities, modules)} of ${modules.length} modules`),
    },
    {
      id: "approval",
      header: "Approval",
      className: "text-muted-foreground",
      cell: (row) => (row.role === "administrator" ? "Not needed" : row.requiresApproval ? "Always" : "By rules"),
    },
    { id: "status", header: "Status", cell: (row) => <Badge tone={STATUS_BADGE[row.status].tone}>{STATUS_BADGE[row.status].label}</Badge> },
  ], [businessId, modules]);
  const { dropdown, shownColumns } = useColumns({ storageKey: "users", businessId, columns });

  return (
    <div>
      <ListToolbar className="justify-between">
        <SearchInput value={query} onChange={setQuery} placeholder="Search users…" />
        <div className="flex items-center gap-1.5">
          {dropdown}
          <AddUserDialog
            businessId={businessId}
            allowedModules={allowedModules}
            accountBusinesses={accountBusinesses}
            copySources={copySources}
          />
        </div>
      </ListToolbar>
      <ListTableCard>
        <div className="overflow-x-auto">
          <table className="data-table min-w-table-lg">
            <thead>
              <tr>
                {shownColumns.map((column) => (
                  <th key={column.id}>{column.header}</th>
                ))}
                <th className="w-24" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => {
                const editable = !row.current && !row.isOwner;
                const href = `/b/${businessId}/settings/users/${row.membershipId}`;
                return (
                  <tr key={row.membershipId} className="cursor-pointer" onClick={() => router.push(href)}>
                    {shownColumns.map((column) => (
                      <td key={column.id} className={column.className}>
                        {column.cell(row)}
                      </td>
                    ))}
                    <td onClick={(e) => e.stopPropagation()} data-no-row-click>
                      {editable && (
                        <div className="flex items-center justify-end gap-0.5">
                          <ListRowActions name={row.name} editHref={href} />
                          <MemberActionsMenu
                            businessId={businessId}
                            member={{ membershipId: row.membershipId, userId: row.userId, name: row.name, email: row.email, status: row.status }}
                          />
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </ListTableCard>
    </div>
  );
}

