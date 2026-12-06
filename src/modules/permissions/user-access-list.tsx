"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Mail,
  MoreHorizontal,
  RotateCcw,
  Send,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserPlus,
} from "lucide-react";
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
import {
  DialogContent,
  DialogDescription,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  moduleKeys,
  getAvailableActionsForModule,
  getModuleDefinition,
  getActionDefinition,
  parseCapabilities,
  type ModuleKey,
  type ActionKey,
  type ModuleCapabilities,
} from "@/core/permissions/module-access";
import {
  createInvitationLinkAction,
  createPasswordResetLinkAction,
  inviteBusinessUserAction,
  removeBusinessUserAction,
  resendInvitationAction,
  sendPasswordResetAction,
  toggleUserSuspensionAction,
  updateMembershipAction,
} from "./actions";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/ui/select";
import { copyToClipboard } from "@/lib/clipboard";

export type UserAccess = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: "administrator" | "standard";
  requiresApproval?: boolean;
  modules: ModuleKey[];
  capabilities?: ModuleCapabilities;
  current: boolean;
  status: "registered" | "invited" | "suspended";
  isOwner?: boolean;
};

const ROW_ROLE_OPTIONS = [
  { value: "administrator", label: "Administrator" },
  { value: "standard", label: "Standard User" },
];
const ROW_APPROVAL_OPTIONS = [
  { value: "direct", label: "Can proceed without approval" },
  { value: "requires_approval", label: "Requires approval before posting" },
];
const INVITE_ROLE_OPTIONS = [
  { value: "standard", label: "Standard User (Selective module access)" },
  { value: "administrator", label: "Administrator (Full business access)" },
];
const INVITE_APPROVAL_OPTIONS = [
  { value: "direct", label: "Can proceed without approval (posts directly if permitted)" },
  { value: "requires_approval", label: "Requires approval before posting / issuing" },
];

function StatusBadge({ status }: { status: UserAccess["status"] }) {
  if (status === "invited") {
    return (
      <Badge tone="warning" className="gap-1 font-normal text-xs">
        <Mail className="size-3" /> Invitation Sent
      </Badge>
    );
  }
  if (status === "suspended") {
    return (
      <Badge tone="danger" className="gap-1 font-normal text-xs">
        <Ban className="size-3" /> Suspended
      </Badge>
    );
  }
  return (
    <Badge tone="success" className="gap-1 font-normal text-xs">
      <CheckCircle2 className="size-3" /> Registered
    </Badge>
  );
}

function AccessRow({
  businessId,
  entry,
  onDeleted,
}: {
  businessId: string;
  entry: UserAccess;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const [role, setRole] = useState(entry.role);
  const [requiresApproval, setRequiresApproval] = useState(Boolean(entry.requiresApproval));
  const [capabilities, setCapabilities] = useState<ModuleCapabilities>(() => {
    if (entry.capabilities) return entry.capabilities;
    return parseCapabilities(entry.role, JSON.stringify(entry.modules));
  });
  const [expandedModule, setExpandedModule] = useState<ModuleKey | null>(null);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [status, setStatus] = useState<UserAccess["status"]>(entry.status);
  const [pending, setPending] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const { ask, dialog: confirmDialog } = useConfirmDialog();

  useEffect(() => {
    setRole(entry.role);
    setRequiresApproval(Boolean(entry.requiresApproval));
    setCapabilities(
      entry.capabilities ?? parseCapabilities(entry.role, JSON.stringify(entry.modules))
    );
    setStatus(entry.status);
  }, [entry.role, entry.requiresApproval, entry.modules, entry.capabilities, entry.status]);

  const activeModules = moduleKeys.filter((m) => (capabilities[m]?.length ?? 0) > 0);

  function toggleModule(module: ModuleKey) {
    const isCurrentlyActive = (capabilities[module]?.length ?? 0) > 0;
    if (isCurrentlyActive && expandedModule === module) {
      setExpandedModule(null);
    }
    setCapabilities((prev) => ({
      ...prev,
      [module]: isCurrentlyActive ? [] : [...getAvailableActionsForModule(module)],
    }));
  }

  function toggleAction(module: ModuleKey, action: ActionKey) {
    setCapabilities((prev) => {
      const currentActions = prev[module] || [];
      const hasAction = currentActions.includes(action);
      let nextActions: ActionKey[];
      if (hasAction) {
        if (action === "view") {
          nextActions = [];
        } else {
          nextActions = currentActions.filter((a) => a !== action);
        }
      } else {
        nextActions = [...currentActions, action];
        if (!nextActions.includes("view")) {
          nextActions.unshift("view");
        }
      }
      return {
        ...prev,
        [module]: nextActions,
      };
    });
  }

  function selectAllModules() {
    const all = {} as ModuleCapabilities;
    for (const m of moduleKeys) {
      all[m] = [...getAvailableActionsForModule(m)];
    }
    setCapabilities(all);
  }

  function deselectAllModules() {
    const reset = {} as ModuleCapabilities;
    for (const m of moduleKeys) {
      reset[m] = [];
    }
    setCapabilities(reset);
    setExpandedModule(null);
  }

  const savedCapabilities = useMemo(
    () => entry.capabilities ?? parseCapabilities(entry.role, JSON.stringify(entry.modules)),
    [entry.capabilities, entry.role, entry.modules],
  );

  const isDirty = useMemo(() => {
    if (role !== entry.role) return true;
    if (role === "standard" && requiresApproval !== Boolean(entry.requiresApproval)) return true;
    if (role === "standard") {
      for (const m of moduleKeys) {
        const curr = [...(capabilities[m] || [])].sort();
        const orig = [...(savedCapabilities[m] || [])].sort();
        if (curr.length !== orig.length || curr.some((v, idx) => v !== orig[idx])) {
          return true;
        }
      }
    }
    return false;
  }, [role, entry.role, requiresApproval, entry.requiresApproval, capabilities, savedCapabilities]);

  async function save() {
    setPending(true);
    const result = await updateMembershipAction(
      businessId,
      entry.membershipId,
      role,
      activeModules,
      role === "administrator" ? undefined : capabilities,
      role === "administrator" ? false : requiresApproval
    );
    setPending(false);
    if (result.error) toast.error(result.error);
    else {
      toast.success(`Access updated for ${entry.name}.`);
      router.refresh();
    }
  }

  async function handleCopyInviteLink() {
    setActionPending(true);
    const result = await createInvitationLinkAction(businessId, entry.userId);
    setActionPending(false);
    if (result.error) {
      toast.error(result.error);
    } else if (result.data?.inviteUrl) {
      const copied = await copyToClipboard(result.data.inviteUrl);
      if (copied) {
        toast.success("Invitation setup link copied to clipboard!");
      } else {
        toast.info("Copy the invitation link", { description: result.data.inviteUrl, duration: Infinity });
      }
    }
  }

  async function handleCopyResetLink() {
    setActionPending(true);
    const result = await createPasswordResetLinkAction(businessId, entry.userId);
    setActionPending(false);
    if (result.error) {
      toast.error(result.error);
    } else if (result.data?.resetUrl) {
      const copied = await copyToClipboard(result.data.resetUrl);
      if (copied) {
        toast.success("Password reset link copied to clipboard!");
      } else {
        toast.info("Copy the password reset link", { description: result.data.resetUrl, duration: Infinity });
      }
    }
  }

  async function handleResendInvite() {
    setActionPending(true);
    const result = await resendInvitationAction(businessId, entry.userId);
    setActionPending(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      if (result.data?.emailDelivery && !result.data.emailDelivery.success) {
        toast.warning(
          `Invitation regenerated, but email delivery failed: ${result.data.emailDelivery.error || "SMTP offline"}.`
        );
      } else {
        toast.success(`Invitation email resent to ${entry.email}.`);
      }
      if (result.data?.inviteUrl) {
        await copyToClipboard(result.data.inviteUrl);
      }
      router.refresh();
    }
  }

  async function handleSendResetPassword() {
    setActionPending(true);
    const result = await sendPasswordResetAction(businessId, entry.userId);
    setActionPending(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      if (result.data?.emailDelivery && !result.data.emailDelivery.success) {
        toast.warning(
          `Password reset generated, but email delivery failed: ${result.data.emailDelivery.error || "SMTP offline"}.`
        );
      } else {
        toast.success(`Password reset email sent to ${entry.email}.`);
      }
      if (result.data?.resetUrl) {
        await copyToClipboard(result.data.resetUrl);
      }
      router.refresh();
    }
  }

  async function handleToggleSuspension() {
    const nextStatus = status === "suspended" ? "active" : "suspended";
    setActionPending(true);
    const result = await toggleUserSuspensionAction(businessId, entry.userId, nextStatus);
    setActionPending(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      const resolvedStatus =
        nextStatus === "suspended"
          ? "suspended"
          : entry.status === "invited"
            ? "invited"
            : "registered";
      setStatus(resolvedStatus);
      toast.success(
        nextStatus === "suspended"
          ? `User ${entry.name} has been suspended.`
          : `User ${entry.name} has been reactivated.`
      );
      router.refresh();
    }
  }

  function handleRemoveUser() {
    ask({
      title: `Remove ${entry.name}?`,
      description: `Are you sure you want to remove ${entry.name} (${entry.email}) from this business workspace? Their audit log history will be preserved.`,
      confirmLabel: "Remove user",
      tone: "danger",
      onConfirm: async () => {
        setActionPending(true);
        try {
          const result = await removeBusinessUserAction(businessId, entry.membershipId);
          if (result.error) {
            throw new Error(result.error);
          }
          toast.success(`Removed ${entry.name} from business.`);
          onDeleted?.();
          router.refresh();
        } finally {
          setActionPending(false);
        }
      },
    });
  }

  return (
    <article className="rounded-lg border border-border bg-surface-raised p-4 transition-colors">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-semibold text-foreground text-sm flex items-center gap-1.5">
              <span>{entry.name}</span>
              {entry.current && (
                <span className="text-xs font-normal text-muted-foreground">(you)</span>
              )}
              {entry.isOwner && (
                <Badge tone="neutral" className="gap-1 font-normal text-[11px] py-0 px-1.5">
                  <Shield className="size-3 text-primary" /> Owner
                </Badge>
              )}
            </p>
            <StatusBadge status={status} />
          </div>
          <p className="text-xs text-muted-foreground">{entry.email}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor={`role-${entry.membershipId}`} className="sr-only">
            Role
          </Label>
          <div
            className="w-40"
            title={
              entry.isOwner
                ? "The workspace owner must remain an administrator"
                : entry.current
                  ? "Another administrator must change your access"
                  : undefined
            }
          >
            <Select
              id={`role-${entry.membershipId}`}
              ariaLabel="Role"
              size="sm"
              value={role}
              disabled={entry.current || entry.isOwner}
              onValueChange={(value) => {
                const nextRole = value as typeof role;
                setRole(nextRole);
                if (role === "administrator" && nextRole === "standard") {
                  setMatrixOpen(true);
                }
              }}
              options={ROW_ROLE_OPTIONS}
            />
          </div>
          {role === "standard" && (
            <div className="w-64" title="Choose whether this user requires checker approval before posting/issuing documents">
              <Select
                id={`approval-${entry.membershipId}`}
                ariaLabel={`Approval policy for ${entry.name}`}
                size="sm"
                value={requiresApproval ? "requires_approval" : "direct"}
                disabled={entry.current || entry.isOwner}
                onValueChange={(value) => setRequiresApproval(value === "requires_approval")}
                options={ROW_APPROVAL_OPTIONS}
              />
            </div>
          )}
          {role === "standard" && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setMatrixOpen((prev) => !prev)}
              className="h-8 text-xs gap-1"
            >
              <SlidersHorizontal className="size-3.5" />
              <span>Configure permissions ({activeModules.length} of {moduleKeys.length} modules)</span>
              {matrixOpen ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </Button>
          )}
          <Button press permission={"save"}
            variant="secondary"
            size="sm"
            disabled={!isDirty || entry.current || entry.isOwner || pending}
            title={
              entry.isOwner
                ? "The workspace owner must remain an administrator"
                : entry.current
                  ? "Another administrator must change your access"
                  : !isDirty
                    ? "No unsaved access changes"
                    : undefined
            }
            onClick={save}
            className="h-8 text-xs"
          >
            Save Access
          </Button>

          {/* User Actions */}
          {!entry.current && !entry.isOwner && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={actionPending}
                  aria-label={`More actions for ${entry.name}`}
                  className="h-8 text-xs gap-1"
                >
                  <MoreHorizontal className="size-3.5" />
                  <span>More</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {status === "invited" ? (
                  <>
                    <DropdownMenuItem disabled={actionPending} onSelect={handleCopyInviteLink}>
                      <Copy className="size-4" />
                      <span>Copy Setup Link</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={actionPending} onSelect={handleResendInvite}>
                      <RotateCcw className="size-4" />
                      <span>Resend Email</span>
                    </DropdownMenuItem>
                  </>
                ) : (
                  <>
                    <DropdownMenuItem
                      disabled={actionPending || status === "suspended"}
                      onSelect={handleCopyResetLink}
                    >
                      <Copy className="size-4" />
                      <span>Copy Reset Link</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={actionPending || status === "suspended"}
                      onSelect={handleSendResetPassword}
                    >
                      <KeyRound className="size-4" />
                      <span>Send Reset Email</span>
                    </DropdownMenuItem>
                  </>
                )}

                {!entry.isOwner && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={actionPending} onSelect={handleToggleSuspension}>
                      {status === "suspended" ? (
                        <>
                          <UserCheck className="size-4 text-success" />
                          <span>Reactivate User</span>
                        </>
                      ) : (
                        <>
                          <Ban className="size-4 text-warning" />
                          <span>Suspend User</span>
                        </>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      disabled={actionPending}
                      onSelect={handleRemoveUser}
                      className="text-danger focus:text-danger"
                    >
                      <Trash2 className="size-4" />
                      <span>Remove User</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {role === "standard" && matrixOpen && (
        <fieldset className="mt-4 border-t border-border pt-4">
          <div className="flex items-center justify-between">
            <div>
              <legend className="px-1 text-xs font-semibold text-foreground">
                Assigned Modules & Granular Capabilities
              </legend>
              <p className="px-1 text-[11px] text-muted-foreground">
                Grant full module access or click &quot;Customize&quot; to tune action permissions.
              </p>
            </div>
            {!entry.current && (
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={selectAllModules}
                  className="text-primary hover:underline cursor-pointer"
                >
                  Select all
                </button>
                <span className="text-muted-foreground">·</span>
                <button
                  type="button"
                  onClick={deselectAllModules}
                  className="text-muted-foreground hover:underline cursor-pointer"
                >
                  Clear all
                </button>
              </div>
            )}
          </div>

          <div className="mt-3 space-y-2">
            {moduleKeys.map((mod) => {
              const availableActions = getAvailableActionsForModule(mod);
              const modActions = capabilities[mod] || [];
              const isEnabled = modActions.length > 0;
              const isFullAccess = availableActions.every((a) => modActions.includes(a));
              const isExpanded = expandedModule === mod;

              return (
                <div
                  key={mod}
                  className={`rounded-md border transition-colors ${
                    isEnabled
                      ? "border-border bg-surface"
                      : "border-border/60 bg-surface/40 opacity-75"
                  }`}
                >
                  <div className="flex items-center justify-between p-2.5">
                    <label className="flex items-center gap-2.5 text-[13px] text-foreground cursor-pointer select-none font-medium">
                      <input
                        type="checkbox"
                        checked={isEnabled}
                        disabled={entry.current}
                        onChange={() => toggleModule(mod)}
                        className="size-4 rounded border-border accent-primary focus:ring-primary/20"
                      />
                      <span>{getModuleDefinition(mod)?.label ?? mod}</span>
                      {isEnabled && (
                        <span className="text-[11px] font-normal text-muted-foreground">
                          {isFullAccess ? (
                            <Badge tone="success" className="text-[10px] py-0 px-1 font-normal">
                              Full access
                            </Badge>
                          ) : modActions.length === 1 && modActions[0] === "view" ? (
                            <Badge tone="info" className="text-[10px] py-0 px-1 font-normal">
                              View only
                            </Badge>
                          ) : (
                            <Badge tone="neutral" className="text-[10px] py-0 px-1 font-normal">
                              {modActions.length} of {availableActions.length} actions
                            </Badge>
                          )}
                        </span>
                      )}
                    </label>

                    {isEnabled && !entry.current && (
                      <button
                        type="button"
                        onClick={() => setExpandedModule(isExpanded ? null : mod)}
                        className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer px-1.5 py-0.5 rounded hover:bg-surface-raised"
                      >
                        <SlidersHorizontal className="size-3" />
                        <span>{isExpanded ? "Hide actions" : "Customize"}</span>
                        {isExpanded ? (
                          <ChevronUp className="size-3" />
                        ) : (
                          <ChevronDown className="size-3" />
                        )}
                      </button>
                    )}
                  </div>

                  {isExpanded && isEnabled && (
                    <div className="border-t border-border/80 bg-surface-raised/50 p-3 pt-2">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          Sub-permissions for {getModuleDefinition(mod)?.label ?? mod}:
                        </span>
                        <div className="flex gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() =>
                              setCapabilities((prev) => ({
                                ...prev,
                                [mod]: [...availableActions],
                              }))
                            }
                            className="text-primary hover:underline cursor-pointer"
                          >
                            All actions
                          </button>
                          <span className="text-muted-foreground">·</span>
                          <button
                            type="button"
                            onClick={() =>
                              setCapabilities((prev) => ({
                                ...prev,
                                [mod]: ["view"],
                              }))
                            }
                            className="text-muted-foreground hover:underline cursor-pointer"
                          >
                            View only
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {availableActions.map((action) => {
                          const actionMeta = getActionDefinition(action);
                          const isActionChecked = modActions.includes(action);

                          return (
                            <label
                              key={action}
                              className="flex items-start gap-2 text-xs text-foreground cursor-pointer select-none rounded p-1 hover:bg-surface"
                            >
                              <input
                                type="checkbox"
                                checked={isActionChecked}
                                disabled={entry.current}
                                onChange={() => toggleAction(mod, action)}
                                className="mt-0.5 size-3.5 rounded border-border accent-primary focus:ring-primary/20"
                              />
                              <div>
                                <span className="font-medium">{actionMeta.label}</span>
                                {actionMeta.description && (
                                  <p className="text-[10px] text-muted-foreground leading-tight">
                                    {actionMeta.description}
                                  </p>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </fieldset>
      )}
      {confirmDialog}
    </article>
  );
}

export function UserAccessList({ businessId, users }: { businessId: string; users: UserAccess[] }) {
  const router = useRouter();
  const [items, setItems] = useState<UserAccess[]>(users);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"administrator" | "standard">("standard");
  const [inviteRequiresApproval, setInviteRequiresApproval] = useState(false);
  const [selectedModules, setSelectedModules] = useState<ModuleKey[]>([
    "sales",
    "purchases",
    "inventory",
  ]);
  const [inviteCapabilities, setInviteCapabilities] = useState<ModuleCapabilities>(() => {
    return parseCapabilities("standard", ["sales", "purchases", "inventory"]);
  });
  const [expandedInviteModule, setExpandedInviteModule] = useState<ModuleKey | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    setItems(users);
  }, [users]);

  function toggleInviteModule(module: ModuleKey) {
    const isCurrentlyActive = (inviteCapabilities[module]?.length ?? 0) > 0;
    if (isCurrentlyActive && expandedInviteModule === module) {
      setExpandedInviteModule(null);
    }
    const nextActions = isCurrentlyActive ? [] : [...getAvailableActionsForModule(module)];
    setInviteCapabilities((prev) => ({
      ...prev,
      [module]: nextActions,
    }));
    setSelectedModules((curr) =>
      isCurrentlyActive ? curr.filter((m) => m !== module) : [...curr, module]
    );
  }

  function toggleInviteAction(module: ModuleKey, action: ActionKey) {
    const current = inviteCapabilities[module] || [];
    const hasAction = current.includes(action);
    let next: ActionKey[];
    if (hasAction) {
      if (action === "view") {
        next = [];
      } else {
        next = current.filter((a) => a !== action);
      }
    } else {
      next = [...current, action];
      if (!next.includes("view")) next.unshift("view");
    }
    const nextCaps = { ...inviteCapabilities, [module]: next };
    setInviteCapabilities(nextCaps);
    setSelectedModules(moduleKeys.filter((m) => (nextCaps[m]?.length ?? 0) > 0));
  }

  async function handleInvite(sendEmail: boolean = true) {
    setError("");
    setCreatedInviteUrl(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Please provide a valid email address.");
      return;
    }

    setPending(true);

    try {
      const result = await inviteBusinessUserAction(businessId, {
        email: cleanEmail,
        role,
        modules: role === "standard" ? selectedModules : (moduleKeys as unknown as string[]),
        capabilities: role === "standard" ? inviteCapabilities : undefined,
        requiresApproval: role === "standard" ? inviteRequiresApproval : false,
        sendEmail,
      });

      if (result.error) {
        setError(result.error);
        return;
      }

      if (result.data) {
        if (result.data.status === "registered") {
          toast.success(`Team member (${cleanEmail}) added to workspace.`);
          setOpen(false);
          setEmail("");
          router.refresh();
        } else {
          if (!sendEmail) {
            toast.success(`Invitation link generated for ${cleanEmail}!`);
          } else if (result.data.emailDelivery && !result.data.emailDelivery.success) {
            toast.warning(
              `Invitation created, but email delivery failed: ${result.data.emailDelivery.error || "SMTP offline"}. Please share the direct registration link.`
            );
          } else {
            toast.success(`Invitation link sent to ${cleanEmail}.`);
          }
          if (result.data.inviteUrl) {
            setCreatedInviteUrl(result.data.inviteUrl);
            await copyToClipboard(result.data.inviteUrl);
          } else {
            setOpen(false);
            setEmail("");
          }
          router.refresh();
        }
      }
    } finally {
      setPending(false);
    }
  }

  async function handleCopyInvite() {
    if (createdInviteUrl) {
      const copied = await copyToClipboard(createdInviteUrl);
      if (copied) {
        setCopiedLink(true);
        toast.success("Invitation link copied to clipboard!");
        setTimeout(() => setCopiedLink(false), 3000);
      } else {
        toast.info("Copy the invitation link", { description: createdInviteUrl, duration: Infinity });
      }
    }
  }

  return (
    <>
      <div className="mb-4 flex justify-between items-center">
        <div>
          <p className="text-xs text-muted-foreground">
            {items.length} {items.length === 1 ? "team member" : "team members"} total
          </p>
        </div>
        <DialogRoot
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (!nextOpen) {
              setError("");
              setCreatedInviteUrl(null);
            }
          }}
        >
          <DialogTrigger asChild>
            <Button className="gap-1.5">
              <UserPlus className="size-4" /> Add Team Member
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
            <DialogTitle>Invite Team Member</DialogTitle>
            <DialogDescription>
              Enter the colleague&apos;s email address and assign their role. You can send a setup
              link by email or generate a direct setup link to copy and share.
            </DialogDescription>

            {createdInviteUrl ? (
              <div className="mt-4 space-y-4">
                <div className="rounded-lg border border-success/30 bg-success/10 p-3.5 text-xs text-success">
                  <div className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="size-4 text-success" />
                    Invitation Link Ready
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    The registration setup link is ready. You can copy and share it with your
                    colleague:
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <Input
                      readOnly
                      value={createdInviteUrl}
                      className="text-xs font-mono bg-surface"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={handleCopyInvite}
                      className="shrink-0 gap-1"
                    >
                      {copiedLink ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      {copiedLink ? "Copied" : "Copy"}
                    </Button>
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button
                    onClick={() => {
                      setOpen(false);
                      setEmail("");
                      setCreatedInviteUrl(null);
                      router.refresh();
                    }}
                  >
                    Done
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="mt-4 space-y-4 text-xs">
                  <div className="space-y-1.5">
                    <Label htmlFor="user-email" required>Email Address</Label>
                    <Input
                      id="user-email"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="colleague@company.com"
                      autoFocus
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="new-user-role" required>Role</Label>
                    <Select
                      id="new-user-role"
                      ariaLabel="Role"
                      value={role}
                      onValueChange={(value) => setRole(value as typeof role)}
                      options={INVITE_ROLE_OPTIONS}
                    />
                  </div>

                  {role === "standard" && (
                    <div className="space-y-3 border-t border-border pt-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="new-user-approval">Posting Approval Control</Label>
                        <Select
                          id="new-user-approval"
                          ariaLabel="Posting Approval Control"
                          value={inviteRequiresApproval ? "requires_approval" : "direct"}
                          onValueChange={(value) => setInviteRequiresApproval(value === "requires_approval")}
                          options={INVITE_APPROVAL_OPTIONS}
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <Label>Initial Visible Modules & Actions</Label>
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedModules([...moduleKeys]);
                              const all = {} as ModuleCapabilities;
                              for (const m of moduleKeys) all[m] = [...getAvailableActionsForModule(m)];
                              setInviteCapabilities(all);
                            }}
                            className="text-primary hover:underline cursor-pointer"
                          >
                            Select all
                          </button>
                          <span className="text-muted-foreground">·</span>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedModules(["sales", "purchases", "inventory"]);
                              setInviteCapabilities(
                                parseCapabilities("standard", ["sales", "purchases", "inventory"])
                              );
                            }}
                            className="text-muted-foreground hover:underline cursor-pointer"
                          >
                            Default
                          </button>
                        </div>
                      </div>
                      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                        {moduleKeys.map((mod) => {
                          const availableActions = getAvailableActionsForModule(mod);
                          const modActions = inviteCapabilities[mod] || [];
                          const isEnabled = modActions.length > 0;
                          const isExpanded = expandedInviteModule === mod;

                          return (
                            <div
                              key={mod}
                              className="rounded border border-border/70 p-2 bg-surface text-[12px]"
                            >
                              <div className="flex items-center justify-between">
                                <label className="flex items-center gap-2 cursor-pointer select-none text-muted-foreground hover:text-foreground">
                                  <input
                                    type="checkbox"
                                    checked={isEnabled}
                                    onChange={() => toggleInviteModule(mod)}
                                    className="size-3.5 rounded border-border accent-primary"
                                  />
                                  <span className="font-medium text-foreground">
                                    {getModuleDefinition(mod)?.label ?? mod}
                                  </span>
                                </label>

                                {isEnabled && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedInviteModule(isExpanded ? null : mod)
                                    }
                                    className="text-[10px] text-primary hover:underline"
                                  >
                                    {isExpanded ? "Done" : "Customize"}
                                  </button>
                                )}
                              </div>

                              {isExpanded && isEnabled && (
                                <div className="mt-2 pt-2 border-t border-border/60 grid grid-cols-2 gap-1.5 pl-5">
                                  {availableActions.map((action) => (
                                    <label
                                      key={action}
                                      className="flex items-center gap-1.5 text-[11px] cursor-pointer"
                                    >
                                      <input
                                        type="checkbox"
                                        checked={modActions.includes(action)}
                                        onChange={() => toggleInviteAction(mod, action)}
                                        className="size-3 rounded border-border accent-primary"
                                      />
                                      <span>{getActionDefinition(action).label}</span>
                                    </label>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {error && (
                  <div className="mt-3">
                    <FormError message={error} />
                  </div>
                )}

                <div className="mt-5 flex justify-end gap-2 flex-wrap">
                  <Button press variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button press
                    type="button"
                    variant="secondary"
                    disabled={pending}
                    onClick={() => handleInvite(false)}
                    className="gap-1.5"
                    title="Generate direct link without sending an email"
                  >
                    <Copy className="size-3.5" />
                    {pending ? "Creating..." : "Create & Copy Link"}
                  </Button>
                  <Button
                    type="button"
                    disabled={pending}
                    onClick={() => handleInvite(true)}
                    className="gap-1.5"
                  >
                    <Send className="size-3.5" />
                    {pending ? "Sending..." : "Send Login Link"}
                  </Button>
                </div>
              </>
            )}
          </DialogContent>
        </DialogRoot>
      </div>

      <div className="space-y-3">
        {items.map((entry) => (
          <AccessRow
            key={entry.membershipId}
            businessId={businessId}
            entry={entry}
            onDeleted={() => {
              setItems((prev) => prev.filter((item) => item.membershipId !== entry.membershipId));
            }}
          />
        ))}
      </div>

      <div className="mt-6 flex items-start gap-3 rounded-lg border border-info/20 bg-info/5 p-4 text-sm">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-info" />
        <div className="text-muted-foreground text-xs leading-relaxed space-y-1">
          <p className="font-medium text-foreground">
            Selective Module & Action-Level Permission Enforcement
          </p>
          <p>
            When a standard user is assigned specific modules or fine-grained capabilities (View, Create,
            Edit, Delete, Post/Approve, Export), unauthorized modules and operational actions are
            strictly enforced both on the client navigation and by server-side guards.
          </p>
        </div>
      </div>
    </>
  );
}
