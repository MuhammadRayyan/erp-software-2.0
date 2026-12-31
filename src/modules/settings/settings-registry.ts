import { hasWords } from "@/lib/has-words";
import {
  Banknote,
  Bug,
  Building2,
  CalendarClock,
  Coins,
  DatabaseBackup,
  FileCode2,
  FileInput,
  FileSpreadsheet,
  FileText,
  Hash,
  History,
  ListChecks,
  ListPlus,
  LockKeyhole,
  Mail,
  ReceiptText,
  Ruler,
  Scale,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  Users,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import type { AccountFeatureKey, AccountFeatures } from "@/core/permissions/account-features";
import type { ModuleKey } from "@/core/permissions/module-access";

interface SettingAccess {
  requiresAdmin?: boolean;
  requiresSuperAdmin?: boolean;
  /** Needs Settings › "Back up and restore" (administrators have it). */
  requiresBackup?: boolean;
  /** Open to every member, even without the settings module. */
  isPersonal?: boolean;
  /** Hidden while the platform admin has this feature off for the account (account-features.ts); its page guards itself too. */
  feature?: AccountFeatureKey;
  /** Hidden while the approval process is switched off (approvals-switch.ts). */
  requiresApprovals?: boolean;
  /** A page of this module rather than of Settings: whoever has the module sees it, with or without the settings module. */
  module?: ModuleKey;
  /** With `module`: takes the settings module as well. */
  requiresSettings?: boolean;
}

/** A tab of a settings page, reached with `?tab=<tab>`. Listed so search can jump straight to it. */
interface SettingTabEntry extends SettingAccess {
  id: string;
  title: string;
  tab: string;
  keywords: string;
}

/**
 * One settings page: one row on the Settings page. A page's first tab is the page
 * itself; its other tabs show up in search and the command palette only.
 */
interface SettingPageEntry extends SettingAccess {
  id: string;
  title: string;
  /** Path relative to `/b/[businessId]`, e.g. `/settings/business-profile`, or a module's own page */
  path: string;
  icon: LucideIcon;
  keywords: string;
  /** `path` is a page outside the business. */
  outside?: boolean;
  tabs?: readonly SettingTabEntry[];
}

export interface SettingGroupDef {
  id: string;
  category: string;
  icon: LucideIcon;
  /** Not on the Settings page: the search finds it, and it is opened from somewhere else. */
  elsewhere?: boolean;
  items: readonly SettingPageEntry[];
}

/** The Settings page, in its order. The keywords hold the names pages had before, and what people call them. */
export const SETTINGS_GROUPS: readonly SettingGroupDef[] = [
  {
    id: "business",
    category: "Business",
    icon: Building2,
    items: [
      {
        id: "business-profile",
        title: "Business details",
        path: "/settings/business-profile",
        icon: Building2,
        keywords: "business profile company name trading legal registration trade licence license trn",
        tabs: [
          { id: "business-details", title: "Details", tab: "details", keywords: "company name trading legal registration" },
          {
            id: "business-contact",
            title: "Contact & address",
            tab: "contact",
            keywords: "contact address phone email website emirate city country registered address",
          },
          { id: "business-branding", title: "Branding", tab: "branding", keywords: "logo branding letterhead brand image stamp" },
          {
            id: "localization",
            title: "Regional formats",
            tab: "regional",
            keywords: "date time format calendar fiscal financial year regional timezone localization",
          },
        ],
      },
      {
        id: "users",
        title: "Users",
        path: "/settings/users",
        icon: ShieldCheck,
        keywords: "users & permissions members access roles rights admin security invite team",
        requiresAdmin: true,
        tabs: [
          { id: "users-list", title: "Users", tab: "users", keywords: "users members invite" },
          {
            id: "approvals",
            title: "Approval rules",
            tab: "approvals",
            keywords: "approval maker checker threshold spend limits workflow",
            requiresApprovals: true,
          },
        ],
      },
      {
        id: "customize",
        title: "Menu",
        path: "/settings/customize",
        icon: SlidersHorizontal,
        keywords: "customize menu modules tabs hide show sidebar navigation",
      },
      {
        id: "backups",
        title: "Backups",
        path: "/settings/backups",
        icon: DatabaseBackup,
        keywords: "backup restore point undo download copy recover earlier version",
        requiresBackup: true,
      },
      {
        id: "activity-log",
        title: "Activity log",
        path: "/settings/activity-log",
        icon: History,
        keywords: "activity audit log history user trail tracking actions",
        isPersonal: true,
        tabs: [
          { id: "activity-log-entries", title: "Activity", tab: "log", keywords: "activity audit", isPersonal: true },
          {
            id: "activity-log-retention",
            title: "Delete old activity",
            tab: "retention",
            keywords: "retention cleanup prune purge audit history keep days",
            isPersonal: true,
            requiresAdmin: true,
          },
        ],
      },
    ],
  },
  {
    id: "documents",
    category: "Documents",
    icon: FileText,
    items: [
      {
        id: "document-templates",
        title: "PDF templates",
        path: "/settings/document-templates",
        icon: FileText,
        keywords: "template pdf invoice print layout colour color design paper letterhead fields columns show hide",
      },
      {
        id: "email",
        title: "Email",
        path: "/settings/email",
        icon: Mail,
        keywords: "email mail send sent emails log history gmail outlook",
        // Listed even while emailing is off for the account: Sent emails keeps the history readable.
        tabs: [
          {
            id: "email-connection",
            title: "Email connection",
            tab: "connection",
            keywords: "smtp hostinger gmail google outlook microsoft zoho ses server password connect test",
            requiresAdmin: true,
            feature: "email.send_documents",
          },
          { id: "email-signature", title: "Email style & signature", tab: "signature", keywords: "signature style footer", feature: "email.send_documents" },
          {
            id: "email-templates",
            title: "Email templates",
            tab: "templates",
            keywords: "templates tokens customer invoice quote message subject body",
            feature: "email.send_documents",
          },
          { id: "sent-emails", title: "Sent emails", tab: "sent-emails", keywords: "sent emails log history delivery failed bounced" },
        ],
      },
      {
        id: "numbering",
        title: "Numbering",
        path: "/settings/numbering",
        icon: Hash,
        keywords: "document defaults numbering prefix padding sequence next number invoice quote order bill receipt payment",
      },
      {
        id: "payment-terms",
        title: "Payment terms",
        path: "/settings/payment-terms",
        icon: CalendarClock,
        keywords: "document defaults payment terms net 30 due date credit terms",
      },
      {
        id: "terms",
        title: "Terms & conditions",
        path: "/settings/terms",
        icon: ScrollText,
        keywords: "document defaults terms conditions standard wording footer",
      },
      {
        id: "form-defaults",
        title: "Defaults",
        path: "/settings/form-defaults",
        icon: FileInput,
        keywords: "document form defaults prices include vat inclusive tax code account notes optional fields tick boxes",
        tabs: [
          { id: "forms", title: "Defaults", tab: "forms", keywords: "form defaults" },
          {
            id: "bill-reading",
            title: "Bill reading",
            tab: "bill-reading",
            keywords: "ai upload bill scan ocr read supplier invoice pdf gemini automatic",
            feature: "purchases.bill_scanning",
          },
        ],
      },
      {
        id: "custom-fields",
        title: "Custom fields",
        path: "/settings/custom-fields",
        icon: ListPlus,
        keywords: "custom fields attributes metadata extra columns",
      },
      {
        id: "units-of-measure",
        title: "Units",
        path: "/settings/units-of-measure",
        icon: Ruler,
        keywords: "document defaults units of measure uom pcs kg hours boxes",
      },
    ],
  },
  {
    id: "accounting",
    category: "Money and tax",
    icon: Scale,
    items: [
      {
        id: "tax",
        title: "VAT",
        path: "/settings/tax",
        icon: ReceiptText,
        keywords: "vat tax uae trn number certificate registration emirate compliance fta",
        tabs: [
          { id: "vat", title: "VAT registration", tab: "vat", keywords: "vat trn registration emirate" },
          {
            id: "tax-codes",
            title: "Tax codes",
            tab: "codes",
            keywords: "tax codes rate percent vat output input standard zero exempt reverse charge",
          },
        ],
      },
      {
        id: "einvoicing",
        title: "E-invoicing",
        path: "/settings/einvoicing",
        icon: FileCode2,
        keywords: "einvoicing e-invoicing einvoice peppol pint asp provider fta submission electronic invoice tax",
        module: "einvoicing",
      },
      {
        id: "bank-rules",
        title: "Bank rules",
        path: "/settings/bank-rules",
        icon: Wand2,
        keywords: "bank rules auto categorization matching automatic statement line reconciliation import",
      },
      {
        id: "currencies",
        title: "Currencies",
        path: "/settings/currencies",
        icon: Coins,
        keywords: "currency currencies exchange rate fx foreign base rate aed usd eur cbuae gain loss",
      },
      {
        id: "opening-balances",
        title: "Opening balances",
        path: "/settings/opening-balances",
        icon: Scale,
        keywords: "books setup opening starting balances suspense equity ledger setup onboarding",
      },
      {
        id: "lock-date",
        title: "Close the books",
        path: "/settings/lock-date",
        icon: LockKeyhole,
        keywords: "books setup lock date close the month year period closing financial lock prevent edits freeze",
        requiresAdmin: true,
      },
    ],
  },
  {
    id: "payroll",
    category: "Payroll",
    icon: Users,
    items: [
      {
        id: "payslip-items",
        title: "Payslip items",
        path: "/payroll/items",
        icon: ListChecks,
        keywords: "payslip items hr payroll salary earnings allowances overtime bonus commission deductions accounts",
        module: "payroll",
      },
      {
        id: "departments",
        title: "Departments",
        path: "/payroll/departments",
        icon: Building2,
        keywords: "departments teams employees staff hr payroll",
        module: "payroll",
      },
      {
        id: "wps",
        title: "Salary file (WPS)",
        path: "/settings/wps",
        icon: FileSpreadsheet,
        keywords: "business profile payroll wps sif mol mohre establishment id routing code",
        module: "payroll",
        requiresSettings: true,
      },
    ],
  },
  {
    id: "elsewhere",
    category: "Elsewhere",
    icon: UserRound,
    elsewhere: true,
    items: [
      {
        id: "profile",
        title: "My account",
        path: "/settings/profile",
        icon: UserRound,
        keywords: "profile user account password change security name personal",
        isPersonal: true,
        tabs: [
          { id: "my-profile", title: "Profile & password", tab: "profile", keywords: "name password signature", isPersonal: true },
          {
            id: "appearance",
            title: "Appearance",
            tab: "appearance",
            keywords: "theme dark light mode font size text density display",
            isPersonal: true,
          },
          {
            id: "preferences",
            title: "Display preferences",
            tab: "preferences",
            keywords: "preferences columns kpi cards reset view",
            isPersonal: true,
          },
        ],
      },
      {
        id: "bank-details",
        title: "IBAN and bank details",
        path: "/banking/accounts",
        icon: Banknote,
        keywords: "iban swift bic bank account number starting balance",
        module: "banking",
      },
      {
        id: "logs",
        title: "Error log",
        path: "/settings/logs",
        icon: Bug,
        keywords: "error log errors logs failures problems troubleshooting crash",
        requiresSuperAdmin: true,
        tabs: [
          { id: "error-log", title: "Error log", tab: "log", keywords: "errors" },
          {
            id: "system-health",
            title: "System health",
            tab: "health",
            keywords: "system health diagnostics memory database wal uptime",
            requiresSuperAdmin: true,
          },
        ],
      },
      {
        id: "businesses",
        title: "Rename or delete a business",
        path: "/businesses",
        icon: Building2,
        keywords: "my businesses archive delete remove new business",
        isPersonal: true,
        outside: true,
      },
    ],
  },
];

export interface ResolvedSettingItem {
  id: string;
  title: string;
  href: string;
  icon: LucideIcon;
  keywords: string;
  /** Title of the page this entry is a tab of; unset for a page. */
  pageTitle?: string;
  isPersonal?: boolean;
  requiresAdmin?: boolean;
  requiresSuperAdmin?: boolean;
  groupId: string;
  groupCategory: string;
}

export interface ResolvedSettingGroup {
  id: string;
  category: string;
  icon: LucideIcon;
  elsewhere?: boolean;
  /** One entry per page (tabs are not listed here). */
  items: ResolvedSettingItem[];
  /** Pages plus the extra tabs this user can open, for search. */
  searchItems: ResolvedSettingItem[];
}

interface VisibilityOptions {
  businessId: string;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  canBackUp?: boolean;
  hasSettingsModule?: boolean;
  /** The user's modules; entries of any other module are left out. */
  modules?: readonly ModuleKey[];
  /** The account's features; entries of a feature that is off are left out (absent: all on). */
  features?: Partial<AccountFeatures>;
  approvalsEnabled?: boolean;
}

export function getVisibleSettingsGroups({
  businessId,
  isAdmin = true,
  isSuperAdmin = false,
  canBackUp = false,
  hasSettingsModule = true,
  modules = [],
  features,
  approvalsEnabled = false,
}: VisibilityOptions): ResolvedSettingGroup[] {
  const canSee = (entry: SettingAccess) =>
    (!entry.feature || features?.[entry.feature] !== false) &&
    (!entry.requiresApprovals || approvalsEnabled) &&
    (entry.module ? modules.includes(entry.module) : hasSettingsModule || entry.isPersonal) &&
    (!entry.requiresSettings || hasSettingsModule) &&
    (!entry.requiresBackup || canBackUp || isAdmin || isSuperAdmin) &&
    (!entry.requiresAdmin || isAdmin || isSuperAdmin) &&
    (!entry.requiresSuperAdmin || isSuperAdmin);

  const groups: ResolvedSettingGroup[] = [];
  for (const group of SETTINGS_GROUPS) {
    const base = { groupId: group.id, groupCategory: group.category };
    const items: ResolvedSettingItem[] = [];
    const searchItems: ResolvedSettingItem[] = [];

    for (const page of group.items) {
      if (!canSee(page)) continue;
      const href = page.outside ? page.path : `/b/${businessId}${page.path}`;
      const pageItem: ResolvedSettingItem = {
        id: page.id,
        title: page.title,
        href,
        icon: page.icon,
        // The first tab is the page itself: what it is found by finds the page.
        keywords: [page.keywords, ...(page.tabs?.[0] && canSee(page.tabs[0]) ? [page.tabs[0].title, page.tabs[0].keywords] : [])].join(" "),
        isPersonal: page.isPersonal,
        requiresAdmin: page.requiresAdmin,
        requiresSuperAdmin: page.requiresSuperAdmin,
        ...base,
      };
      items.push(pageItem);
      searchItems.push(pageItem);

      // Only the others get their own entry.
      for (const tab of page.tabs?.slice(1) ?? []) {
        if (!canSee(tab)) continue;
        searchItems.push({
          id: tab.id,
          title: tab.title,
          href: `${href}?tab=${tab.tab}`,
          icon: page.icon,
          keywords: tab.keywords,
          pageTitle: page.title,
          isPersonal: tab.isPersonal,
          requiresAdmin: tab.requiresAdmin,
          requiresSuperAdmin: tab.requiresSuperAdmin,
          ...base,
        });
      }
    }

    if (items.length > 0) {
      groups.push({ id: group.id, category: group.category, icon: group.icon, elsewhere: group.elsewhere, items, searchItems });
    }
  }
  return groups;
}

/** Every page and tab the user can open, for search and the command palette. */
export function getFlatSettingsItems(options: VisibilityOptions): ResolvedSettingItem[] {
  return getVisibleSettingsGroups(options).flatMap((group) => group.searchItems);
}

/** Every word of the query must begin a word of the title, its page or its keywords. */
export const matchesSettingQuery = (item: ResolvedSettingItem, query: string) => hasWords(`${item.title} ${item.pageTitle ?? ""} ${item.keywords}`, query);
