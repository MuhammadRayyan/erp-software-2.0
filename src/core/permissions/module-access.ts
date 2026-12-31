export const moduleKeys = [
  "sales",
  "purchases",
  "banking",
  "projects",
  "inventory",
  "accounting",
  "reports",
  "payroll",
  "einvoicing",
  "settings",
] as const;
export type ModuleKey = (typeof moduleKeys)[number];

export const STANDARD_ACTIONS = [
  "view",
  "create",
  "edit",
  "delete",
  "post",
  "approve",
  "export",
] as const;
export type StandardAction = (typeof STANDARD_ACTIONS)[number];
export type ActionKey = StandardAction | (string & {});

export interface ActionDefinition {
  key: StandardAction;
  label: string;
  description: string;
}

/** Module-specific actions outside the standard set. */
const EXTRA_ACTION_DEFINITIONS: Record<string, { label: string; description: string }> = {
  submit: { label: "Submit", description: "Send e-invoices to the service provider and retry failed ones" },
  backup: { label: "Back up and restore", description: "Make and download backups, and restore this business to an earlier one" },
  configure: { label: "Configure", description: "Change e-invoicing settings and provider credentials" },
};

export const ACTION_DEFINITIONS: Record<StandardAction, ActionDefinition> = {
  view: { key: "view", label: "View", description: "Read and browse records" },
  create: { key: "create", label: "Create", description: "Create records, and change or delete your own drafts" },
  edit: { key: "edit", label: "Edit", description: "Modify existing records" },
  delete: { key: "delete", label: "Delete", description: "Void, delete, or cancel records" },
  post: { key: "post", label: "Post", description: "Post to general ledger or lock entries" },
  approve: { key: "approve", label: "Approve", description: "Authorize transactions & quotes" },
  export: { key: "export", label: "Export", description: "Download PDF batches, CSV & reports" },
};

export function getActionDefinition(action: ActionKey): ActionDefinition {
  const extra = EXTRA_ACTION_DEFINITIONS[action];
  return (
    ACTION_DEFINITIONS[action as StandardAction] ?? {
      key: action as StandardAction,
      label: extra?.label ?? action.charAt(0).toUpperCase() + action.slice(1),
      description: extra?.description ?? `Perform ${action} action`,
    }
  );
}

export interface ModuleDefinition {
  key: ModuleKey;
  label: string;
  description: string;
  actions: readonly ActionKey[];
}

export const MODULE_DEFINITIONS: Record<ModuleKey, ModuleDefinition> = {
  sales: {
    key: "sales",
    label: "Sales & invoicing",
    description: "Customers, quotes, sales orders, invoices, and credit notes",
    actions: ["view", "create", "edit", "delete", "post", "approve", "export"],
  },
  purchases: {
    key: "purchases",
    label: "Purchases",
    description: "Suppliers, purchase quotes, purchase orders, purchase invoices, and debit notes",
    actions: ["view", "create", "edit", "delete", "post", "approve", "export"],
  },
  banking: {
    key: "banking",
    label: "Banking & accounts",
    description: "Bank accounts, statements, reconciliations, and inter-account transfers",
    actions: ["view", "create", "edit", "delete", "post", "export"],
  },
  projects: {
    key: "projects",
    label: "Projects",
    description: "Project tracking, customer billing assignments, and job costing",
    actions: ["view", "create", "edit", "delete", "export"],
  },
  inventory: {
    key: "inventory",
    label: "Inventory",
    description: "Items, stock levels, delivery notes, goods receipts, and adjustments",
    actions: ["view", "create", "edit", "delete", "post", "export"],
  },
  accounting: {
    key: "accounting",
    label: "General ledger & accounting",
    description: "Chart of accounts, journal entries, ledger, profit, the VAT return, and recoding",
    actions: ["view", "create", "edit", "delete", "post", "export"],
  },
  reports: {
    key: "reports",
    label: "Financial reports & VAT",
    description: "Balance sheet, P&L, general ledger, trial balance, and tax returns",
    actions: ["view", "export"],
  },
  payroll: {
    key: "payroll",
    label: "HR & payroll",
    description: "Employees, pay runs, payslips, deductions, and salary advances",
    actions: ["view", "create", "edit", "delete", "post", "approve", "export"],
  },
  einvoicing: {
    key: "einvoicing",
    label: "E-Invoicing",
    description: "UAE e-invoice status, submission to the service provider, and e-invoicing settings",
    actions: ["view", "submit", "configure"],
  },
  settings: {
    key: "settings",
    label: "Settings & administration",
    description: "Business details, numbering, custom fields, and email dispatch",
    actions: ["view", "edit", "export", "backup"],
  },
};

export type ModuleCapabilities = Record<ModuleKey, ActionKey[]>;

export type ModuleCapabilitiesInput =
  | ModuleKey[]
  | Partial<Record<ModuleKey, ActionKey[] | Record<string, boolean> | boolean>>
  | Record<string, unknown>;

export function getModuleDefinition(module: string): ModuleDefinition | undefined {
  return MODULE_DEFINITIONS[module as ModuleKey];
}

export function getAllModuleDefinitions(): ModuleDefinition[] {
  return moduleKeys.map((key) => MODULE_DEFINITIONS[key]);
}

export function getAvailableActionsForModule(module: ModuleKey): readonly ActionKey[] {
  return MODULE_DEFINITIONS[module]?.actions ?? STANDARD_ACTIONS;
}

export function getFullCapabilities(): ModuleCapabilities {
  const result = {} as ModuleCapabilities;
  for (const mod of moduleKeys) {
    result[mod] = [...getAvailableActionsForModule(mod)];
  }
  return result;
}

export function getEmptyCapabilities(): ModuleCapabilities {
  const result = {} as ModuleCapabilities;
  for (const mod of moduleKeys) {
    result[mod] = [];
  }
  return result;
}

/**
 * What a permission check can name: a module, or a document two modules share.
 * Delivery notes belong to Sales and goods receipts to Purchases; people with
 * only Inventory (storekeepers) work with them too. "payments" is money in and
 * out as listed under Receipts and Payments: customers' (sales), suppliers'
 * (purchases) and other money (banking), where each person sees and records
 * what their own modules allow. "documents" is any document: what every one
 * can have, such as the pictures in its sections. "emails" is the page with
 * the email settings and the sent emails. Reports open with the right of their
 * own module: "sales-reports" with Sales, "purchase-reports" with Purchases,
 * those on stock with Inventory, on the bank with Banking ("stock-files" and
 * "bank-files" are their CSV and PDF), "financials" (profit, ledger, trial
 * balance, VAT) with Accounting; the right to Financial reports opens all but
 * those on stock and the bank. "any-report" is the page
 * that lists them. "costs" is what goods were bought for: whoever keeps stock
 * or sells without a right to purchases or the books sees quantities only.
 * "expenses" is other money paid out: Banking's, and who buys may enter one
 * and see the ones entered by oneself (`otherMoneyScope`).
 */
export type PermissionScope = ModuleKey | "delivery-notes" | "goods-receipts" | "payments" | "documents" | "emails"
  | "sales-reports" | "purchase-reports" | "stock-files" | "bank-files" | "financials" | "any-report" | "costs" | "expenses";
const SHARED_SCOPES: Record<string, readonly ModuleKey[]> = {
  "delivery-notes": ["sales", "inventory"],
  "goods-receipts": ["purchases", "inventory"],
  payments: ["sales", "purchases", "banking"],
  documents: ["sales", "purchases", "inventory"],
  emails: ["settings", "sales", "purchases"],
  "sales-reports": ["sales", "reports"],
  "purchase-reports": ["purchases", "reports"],
  "stock-files": ["inventory", "reports"],
  "bank-files": ["banking", "reports"],
  financials: ["accounting", "reports"],
  costs: ["purchases", "accounting", "reports"],
  expenses: ["banking", "purchases"],
  "any-report": ["reports", "accounting", "sales", "purchases", "banking", "inventory"],
};
/** The modules of a scope; a right in any one of them is enough. */
export const scopeModules = (scope: PermissionScope): readonly ModuleKey[] => SHARED_SCOPES[scope] ?? [scope as ModuleKey];

/**
 * Why something is refused, in the words people see in Users: "You don't have
 * the right to post in Sales & invoicing. Ask an administrator." `scope` may
 * be several modules, joined by commas as in the address of the refusal page.
 */
export function permissionRefusal(scope: string | undefined, action: ActionKey = "view"): string {
  const { right, where } = wordsOfRight(scope, action);
  return `You don't have the right to ${right} ${where}. Ask an administrator.`;
}

/** The same on the page shown instead of one that may not be opened, whose title says the first half. */
export function rightToAskFor(scope: string | undefined, action: ActionKey = "view"): string {
  if (!scope) return "Ask an administrator.";
  const { right, where } = wordsOfRight(scope, action);
  return `Ask an administrator for the right to ${right} ${where}.`;
}

/** On a draft of somebody who can't finish it: "Someone with the right to post in Sales & invoicing can post this." `step`: the word on the button. */
export function someoneElseCan(scope: PermissionScope, step: string): string {
  const { right, where } = wordsOfRight(scope, "post");
  return `Someone with the right to ${right} ${where} can ${step.split(" ")[0].toLowerCase()} this.`;
}

function wordsOfRight(scope: string | undefined, action: ActionKey) {
  const modules = (scope ?? "").split(",").filter(Boolean).flatMap((entry) => scopeModules(entry as PermissionScope));
  const names = [...new Set(modules.map((entry) => getModuleDefinition(entry)?.label ?? entry))];
  const where = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0] ?? "this page";
  // Approve and Post are one right, called Post in Users.
  const right = getActionDefinition(action === "approve" ? "post" : action).label.toLowerCase();
  return { right: right === "view" ? right : `${right} in`, where };
}

export function moduleForBusinessPath(pathname: string): { businessId: string; module: PermissionScope } | null {
  const [, root, businessId, section, subsection, page] = pathname.split("/");
  if (root !== "b" || !businessId) return null;

  // The two money lists and their "new" page hold what three modules share; a receipt's or payment's own page is its module's.
  if ((!page || page === "new") && (section === "sales" ? subsection === "receipts" : section === "purchases" && subsection === "payments")) {
    return { businessId, module: "payments" };
  }
  if (section === "customers") return { businessId, module: "sales" };
  if (section === "sales") {
    return { businessId, module: subsection === "delivery-notes" ? "delivery-notes" : "sales" };
  }
  if (section === "suppliers") return { businessId, module: "purchases" };
  if (section === "purchases") {
    return { businessId, module: subsection === "goods-receipts" ? "goods-receipts" : "purchases" };
  }
  if (section === "einvoicing") return { businessId, module: "einvoicing" };
  if (section === "settings") {
    if (subsection === "einvoicing") return { businessId, module: "einvoicing" };
    if (subsection === "activity-log" || subsection === "profile" || subsection === "appearance" || subsection === "preferences") return null;
    return { businessId, module: "settings" };
  }
  // A page that leads on to the document of a ledger entry: that document's right.
  if (section === "sources") {
    return { businessId, module: subsection?.startsWith("employee_") ? "payroll" : /^(customer|receipt|sales)_/.test(subsection ?? "") ? "sales" : "purchases" };
  }
  if (section === "payroll") return { businessId, module: "payroll" };
  // Other money's own page; it says itself whose it is.
  if (section === "banking" && subsection === "transactions" && page && page !== "new") return { businessId, module: "expenses" };
  if (
    section === "banking" ||
    section === "projects" ||
    section === "inventory" ||
    section === "accounting"
  ) {
    return { businessId, module: section };
  }
  if (section === "reports") return { businessId, module: subsection ? reportScope(subsection) : "any-report" };
  if (section === "tax") return { businessId, module: "financials" };
  return null;
}

const REPORT_SCOPES: Record<string, PermissionScope> = {
  "sales-by-customer": "sales-reports", "sales-by-item": "sales-reports", "customer-statement": "sales-reports", "accounts-receivable": "sales-reports",
  "purchases-by-supplier": "purchase-reports", "supplier-statement": "purchase-reports", "accounts-payable": "purchase-reports",
  "stock-on-hand": "inventory", "inventory-movement": "inventory", "items-to-deliver": "inventory", "items-to-receive": "inventory",
  "bank-transactions": "banking", "reconciliation-summary": "banking",
};
/** Whose view right opens a report, by the name of its page. */
export const reportScope = (page: string): PermissionScope => REPORT_SCOPES[page] ?? "financials";
/** Whose export right gives its CSV and PDF, besides the right to open it. */
export function reportFileScope(page: string): PermissionScope {
  const scope = reportScope(page);
  return scope === "inventory" ? "stock-files" : scope === "banking" ? "bank-files" : scope;
}

/**
 * What it takes to open a page of a business: each of `scopes`, with each of
 * `actions` (a form is for who may create or edit; a transfer is posted as it
 * is saved). Null: everybody of the business may open it, or it isn't one of
 * its pages. The layout asks it before it shows a page, `useMayOpen` before a
 * link or a button leads there, so the two always agree.
 */
export function rightsToOpen(href: string): { businessId: string; scopes: PermissionScope[]; actions: ActionKey[] } | null {
  const pathname = href.split(/[?#]/, 1)[0];
  const found = moduleForBusinessPath(pathname);
  if (!found) return null;
  const parts = pathname.split("/");
  const [section, page] = parts.slice(3);
  // The page itself says who sees which tab: Sent emails belongs to who sells or buys, the rest to Settings.
  if (section === "settings" && page === "email") return { businessId: found.businessId, scopes: ["emails"], actions: ["view"] };
  const form = parts.includes("edit") ? "edit" : parts.includes("new") ? "create" : null;
  return {
    businessId: found.businessId,
    scopes: [found.module],
    actions: !form ? ["view"] : [found.module === "settings" ? "edit" : form, ...(section === "banking" && page === "transfers" && form === "create" ? ["post"] : [])],
  };
}

/**
 * Normalizes any stored permission schema (legacy string array, capability map, or boolean object)
 * into a standardized ModuleCapabilities dictionary.
 *
 * Backward Compatibility Guarantee:
 * Legacy string arrays like `["sales", "purchases"]` automatically expand to all available
 * actions for those modules by default.
 */
export function parseCapabilities(
  role: "administrator" | "standard",
  value: string | unknown
): ModuleCapabilities {
  if (role === "administrator") return getFullCapabilities();
  if (value == null || value === "") return getEmptyCapabilities();

  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return getEmptyCapabilities();
    }
  }

  const result = getEmptyCapabilities();

  // Legacy format: string[] e.g. ["sales", "purchases"]
  if (Array.isArray(parsed)) {
    for (const mod of moduleKeys) {
      if (parsed.includes(mod)) {
        // "Back up and restore" is only ever given by name.
        result[mod] = getAvailableActionsForModule(mod).filter((action) => action !== "backup");
      }
    }
    return result;
  }

  // Structured capability map: { sales: ["view", "create"], purchases: { view: true } }
  if (typeof parsed === "object" && parsed !== null) {
    const obj = parsed as Record<string, unknown>;

    // Support wildcard at root level e.g. { "*": ["*"] } or { "*": true }
    const rootWildcard = obj["*"] === true || (Array.isArray(obj["*"]) && obj["*"].includes("*"));
    if (rootWildcard) return getFullCapabilities();

    for (const mod of moduleKeys) {
      const raw = obj[mod];
      const available = getAvailableActionsForModule(mod);
      const isActionSupported = (a: string) =>
        available.includes(a) ||
        (a === "approve" && available.includes("post")) ||
        (a === "post" && available.includes("approve"));

      if (raw === true || raw === "*") {
        result[mod] = [...available];
      } else if (Array.isArray(raw)) {
        if (raw.includes("*") || raw.includes("all")) {
          result[mod] = [...available];
        } else {
          const filtered = raw
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            .filter(isActionSupported);
          if (filtered.length > 0 && !filtered.includes("view") && available.includes("view")) {
            filtered.unshift("view");
          }
          result[mod] = filtered;
        }
      } else if (typeof raw === "object" && raw !== null) {
        const filtered = Object.entries(raw)
          .filter(([, enabled]) => Boolean(enabled))
          .map(([action]) => action)
          .filter(isActionSupported);
        if (filtered.length > 0 && !filtered.includes("view") && available.includes("view")) {
          filtered.unshift("view");
        }
        result[mod] = filtered;
      }
    }
    return result;
  }

  return result;
}

/**
 * Backward compatibility parser: Returns an array of accessible ModuleKeys.
 * Handles both legacy arrays and structured capability maps.
 */
export function parseModules(role: "administrator" | "standard", value: string | unknown): ModuleKey[] {
  if (role === "administrator") return [...moduleKeys];
  if (value == null || value === "") return [];

  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }

  if (Array.isArray(parsed)) {
    return moduleKeys.filter((module) => parsed.includes(module));
  }

  if (typeof parsed === "object" && parsed !== null) {
    const caps = parseCapabilities(role, parsed);
    return moduleKeys.filter((module) => caps[module] && caps[module].length > 0);
  }

  return [];
}

/**
 * Evaluates whether a user's capabilities grant permission to perform a specific action within a module.
 * Incorporates ERP standard action inheritance (e.g., write/post implicitly grants view, post/approve alias)
 * and strictly verifies that the target action is defined and valid for the given module.
 */
export function hasPermission(
  capabilities: ModuleCapabilities | undefined | null,
  scope: PermissionScope,
  action: ActionKey
): boolean {
  if (!capabilities) return false;
  const modules = scopeModules(scope);
  if (modules.length > 1) return modules.some((entry) => hasPermission(capabilities, entry, action));
  const key = modules[0];
  if (!moduleKeys.includes(key)) return false;

  const availableActions = getAvailableActionsForModule(key);

  // Workflow equivalence: post and approve are interchangeable workflow terms in ERP
  const isEquivalent = (act: string, target: string) => {
    if (act === target) return true;
    if ((act === "post" && target === "approve") || (act === "approve" && target === "post")) return true;
    return false;
  };

  // If the target action is not a valid action (or workflow equivalent) for this module, deny
  const isValidAction = availableActions.some((a) => isEquivalent(a, action));
  if (!isValidAction) return false;

  const actions = capabilities[key] || [];
  if (actions.length === 0) return false;

  // Wildcard grants all valid actions for this module
  if (actions.includes("*") || actions.includes("all")) return true;

  // Exact action match or workflow alias match
  if (actions.some((a) => isEquivalent(a, action))) return true;

  // View inheritance: Having any operational capability in a module implies read/view access
  if (action === "view" && actions.length > 0) return true;

  return false;
}

/** Whether an address is the page or form of one of these documents. */
export const isPageOf = (href: string, documents: ReadonlySet<string> | undefined) => Boolean(documents?.size && href.split(/[?#]/, 1)[0].split("/").some((part) => documents.has(part)));

/** Whether somebody with these rights may open the page `href` leads to. `ownDrafts`: whoever made a draft may change it with the right to create. */
export function mayOpen(capabilities: ModuleCapabilities, href: string, ownDrafts?: ReadonlySet<string>): boolean {
  const needed = rightsToOpen(href);
  if (!needed) return true;
  const own = isPageOf(href, ownDrafts);
  return needed.scopes.every((scope) => hasPermission(capabilities, scope, "view"))
    && needed.actions.every((action) => hasPermission(capabilities, needed.scopes[0], action) || (own && action === "edit" && hasPermission(capabilities, needed.scopes[0], "create")));
}
