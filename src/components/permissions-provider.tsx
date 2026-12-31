"use client";

import { createContext, useCallback, useContext, useMemo } from "react";
import { usePathname } from "next/navigation";
import { hasPermission, isPageOf, mayOpen, moduleForBusinessPath, type ModuleCapabilities, type PermissionScope, type ActionKey } from "@/core/permissions/module-access";
import type { AccountFeatureKey, AccountFeatures } from "@/core/permissions/account-features";

const PermissionsContext = createContext<{
  capabilities: ModuleCapabilities;
  isAdministrator: boolean;
  isSuperAdmin: boolean;
  approvalsEnabled: boolean;
  requiresApproval: boolean;
  readOnly: boolean;
  features?: AccountFeatures;
  /** The drafts this person made and may change with the right to create (`listOwnDrafts`). */
  ownDrafts?: ReadonlySet<string>;
} | null>(null);
const DocumentWorkflowContext = createContext<ActionKey | undefined>(undefined);
export function PermissionsProvider({
  capabilities,
  isAdministrator,
  isSuperAdmin = false,
  approvalsEnabled = false,
  requiresApproval = false,
  readOnly = false,
  features,
  ownDrafts,
  children,
}: {
  capabilities: ModuleCapabilities;
  isAdministrator: boolean;
  isSuperAdmin?: boolean;
  /** The approval process is switched on (approvals-switch.ts); without it nothing on screen speaks of approvals. */
  approvalsEnabled?: boolean;
  requiresApproval?: boolean;
  /** The account is read-only (trial ended or switched by the platform admin): view and export only. */
  readOnly?: boolean;
  /** The account's features (switched by the platform admin for the whole account). */
  features?: AccountFeatures;
  ownDrafts?: readonly string[];
  children: React.ReactNode;
}) {
  const own = useMemo(() => new Set(ownDrafts), [ownDrafts]);
  return (
    <PermissionsContext.Provider value={{ capabilities, isAdministrator, isSuperAdmin, approvalsEnabled, requiresApproval, readOnly, features, ownDrafts: own }}>
      {children}
    </PermissionsContext.Provider>
  );
}

export function usePermissions() {
  const context = useContext(PermissionsContext);
  return {
    isAdministrator: context?.isAdministrator ?? false,
    isSuperAdmin: context?.isSuperAdmin ?? false,
    requiresApproval: context?.requiresApproval ?? false,
    hasSettingsModule: Boolean(context?.capabilities?.settings?.length),
    readOnly: context?.readOnly ?? false,
  };
}

/**
 * Whether the account has `feature`. Outside a business (no provider) or
 * before features are passed, everything counts as on: the server still checks.
 */
export function useAccountFeature(feature: AccountFeatureKey): boolean {
  const context = useContext(PermissionsContext);
  return context?.features?.[feature] ?? true;
}

export function useApprovalPolicy() {
  const context = useContext(PermissionsContext);
  return {
    approvalsEnabled: context?.approvalsEnabled ?? false,
    requiresApproval: context?.requiresApproval ?? false,
    isAdministrator: context?.isAdministrator ?? false,
  };
}

/**
 * Whether this person sends a draft for approval where others post it: they
 * always need approval, or may not post. While approvals are off nobody does,
 * and who may not post keeps the draft.
 */
export function useSubmitsForApproval(canPost: boolean): boolean {
  const { approvalsEnabled, requiresApproval } = useApprovalPolicy();
  return approvalsEnabled && (requiresApproval || !canPost);
}

/**
 * Whether money can be recorded on an invoice: it is posted as it is saved, so
 * while nothing can wait for approval that takes the right to post.
 */
export function useCanRecordPayment(): boolean {
  const { approvalsEnabled } = useApprovalPolicy();
  const canPost = useActionPermission("post");
  return useActionPermission("create") && (approvalsEnabled || canPost);
}

/** The statuses a list offers to filter by: nothing waits for approval while approvals are off. */
export function useStatusOptions<T extends { value: string }>(options: T[]): T[] {
  const { approvalsEnabled } = useApprovalPolicy();
  return useMemo(() => (approvalsEnabled ? options : options.filter(({ value }) => !value.endsWith("pending_approval"))), [approvalsEnabled, options]);
}

/**
 * Whether this person may open the page an address leads to. Links, buttons
 * and menu entries ask it by themselves (`ui/link`, `ui/button`,
 * `ui/dropdown-menu`), so nothing leads to a refusal. Outside a business, and
 * for addresses that are no page of one, everything may be opened.
 */
export function useMayOpen(): (href: unknown) => boolean {
  const context = useContext(PermissionsContext);
  return useCallback((href) => !context || typeof href !== "string" || mayOpen(context.capabilities, href, context.ownDrafts), [context]);
}

/** For lists of actions: asks one right after the other without a hook for each. On a draft one made oneself (`document`: its id, else the page's own) changing and deleting take no more than the right to create. */
export function usePermissionChecker() {
  const context = useContext(PermissionsContext);
  const workflow = useContext(DocumentWorkflowContext);
  const pathname = usePathname() ?? "";
  const scope = moduleForBusinessPath(pathname);

  return useCallback(
    (action?: ActionKey | ActionKey[], moduleOverride?: PermissionScope | PermissionScope[], document?: string) => {
      if (!action || !context) return true;
      const { capabilities, isAdministrator, readOnly } = context;
      const actions = Array.isArray(action) ? action : [action];
      // Read-only account: reading and downloading only, whatever the role.
      if (readOnly && actions.some((value) => !["view", "export"].includes(value))) return false;

      const own = isPageOf(document ?? pathname, context.ownDrafts);
      const evalModule = (mod: PermissionScope, required: ActionKey) =>
        hasPermission(capabilities, mod, mod === "settings" && !["view", "export", "backup"].includes(required) ? "edit" : required)
        || (own && (required === "edit" || required === "delete") && hasPermission(capabilities, mod, "create"));

      if (moduleOverride) {
        const modules = Array.isArray(moduleOverride) ? moduleOverride : [moduleOverride];
        return modules.some((mod) =>
          actions.every((value) => {
            const required = value === "save" ? (pathname.split("/").includes("edit") ? "edit" : "create") : value;
            return evalModule(mod, required);
          }),
        );
      }

      const targetModule = scope?.module;
      if (!targetModule) {
        return actions.every((a) => a === "view") || isAdministrator;
      }

      return actions.every((value) => {
        const required = value === "save" ? (pathname.split("/").includes("edit") ? "edit" : "create") : value;
        if (workflow && ["create", "edit"].includes(required) && !hasPermission(capabilities, targetModule, workflow)) return false;
        if (scope && pathname.includes(`/b/${scope.businessId}/tax/`) && !["view", "export"].includes(required)) return isAdministrator;
        if (!["view", "export"].includes(required)) {
          if (pathname.includes("/settings/opening-balances")) {
            return hasPermission(capabilities, "settings", "edit") && hasPermission(capabilities, "accounting", "post");
          }
        }
        return evalModule(targetModule, required);
      });
    },
    [context, workflow, pathname, scope],
  );
}

export function useActionPermission(action?: ActionKey | ActionKey[], moduleOverride?: PermissionScope | PermissionScope[]) {
  const check = usePermissionChecker();
  return check(action, moduleOverride);
}

/** Links in lists of entries: null where this person may not open the page (`openableLinks` is the same on the server). */
export function useOpenable() {
  const capabilities = useContext(PermissionsContext)?.capabilities;
  return useCallback((href: string | null) => {
    const scope = href && moduleForBusinessPath(href.split("?")[0])?.module;
    return !scope || !capabilities || hasPermission(capabilities, scope, "view") ? href : null;
  }, [capabilities]);
}

/** Saving a posted document posts it again, and an issued one is issued again: that takes the right to do so, besides `edit`. */
const rightToSaveIn = (status?: string) => {
  const normalized = status?.toLowerCase();
  return normalized === "posted" ? "post" : normalized === "sent" || normalized === "issued" || normalized === "active" ? "approve" : undefined;
};

/** Whether this person may save changes to a document in the given status: Edit is offered only then, on its page and in its list. `module`: the document's, where the page is of another. */
export function useMayEditDocument() {
  const check = usePermissionChecker();
  return useCallback((status?: string, module?: PermissionScope, document?: string) => {
    const right = rightToSaveIn(status);
    return check(right ? ["edit", right] : "edit", module, document);
  }, [check]);
}

export function DocumentWorkflowPermissions({ status, children }: { status?: string; children: React.ReactNode }) {
  const workflow = rightToSaveIn(status);
  const allowed = useActionPermission(workflow);
  return <DocumentWorkflowContext.Provider value={workflow}>
    {allowed ? children : <p role="status" className="text-sm text-muted-foreground">You don’t have permission to change this document. Ask an administrator.</p>}
  </DocumentWorkflowContext.Provider>;
}
