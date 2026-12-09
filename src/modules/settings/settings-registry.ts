import {
  Activity,
  Building2,
  Calendar,
  CalendarClock,
  Coins,
  FileCode2,
  FileInput,
  FileText,
  History,
  LayoutGrid,
  ListOrdered,
  ListPlus,
  Lock,
  Mail,
  Percent,
  ReceiptText,
  Ruler,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  UserRound,
  Wand2,
  type LucideIcon,
} from "lucide-react";

type SettingBadgeTone = "info" | "success" | "neutral" | "warning";

interface SettingEntry {
  id: string;
  title: string;
  subtitle: string;
  /** Path relative to `/b/[businessId]`, e.g. `/settings/business-profile` */
  path: string;
  icon: LucideIcon;
  keywords: string;
  hint?: string;
  requiresAdmin?: boolean;
  requiresSuperAdmin?: boolean;
  isPersonal?: boolean;
}

export interface SettingGroupDef {
  id: string;
  category: string;
  shortLabel: string;
  description: string;
  icon: LucideIcon;
  items: SettingEntry[];
}

export const SETTINGS_GROUPS: readonly SettingGroupDef[] = [
  {
    id: "business",
    category: "Business & regional",
    shortLabel: "Business",
    description: "Company details, regional calendars, theme, and synchronized display settings.",
    icon: Building2,
    items: [
      {
        id: "customize",
        title: "Customize menu",
        subtitle: "Show or hide modules in the sidebar",
        path: "/settings/customize",
        icon: SlidersHorizontal,
        keywords: "customize modules tabs hide show sidebar navigation menu",
        hint: "Modules",
      },
      {
        id: "business-profile",
        title: "Business profile",
        subtitle: "Legal name, tax number and registration",
        path: "/settings/business-profile",
        icon: Building2,
        keywords: "profile company name trading legal registration trn tax mol wps business profile",
        hint: "Business",
      },
      {
        id: "business-contact",
        title: "Contact & address",
        subtitle: "Email, phone, website and registered address",
        path: "/settings/business-profile?tab=contact",
        icon: Building2,
        keywords: "contact address phone email website emirate city country registered address",
        hint: "Business",
      },
      {
        id: "business-branding",
        title: "Branding",
        subtitle: "Logo and letterhead preview",
        path: "/settings/business-profile?tab=branding",
        icon: Building2,
        keywords: "logo branding letterhead brand image",
        hint: "Business",
      },
      {
        id: "localization",
        title: "Regional formats",
        subtitle: "Date and time formats, financial year start",
        path: "/settings/business-profile?tab=regional",
        icon: Calendar,
        keywords: "date time format calendar fiscal financial year regional timezone regional & localization",
        hint: "Regional",
      },
      {
        id: "appearance",
        title: "Appearance",
        subtitle: "Light or dark theme, font and text size",
        path: "/settings/profile?tab=appearance",
        icon: Sun,
        keywords: "appearance theme dark light mode font size text density display style personal appearance & theme",
        hint: "Personal",
        isPersonal: true,
      },
      {
        id: "preferences",
        title: "Display preferences",
        subtitle: "Saved column and dashboard card choices",
        path: "/settings/profile?tab=preferences",
        icon: LayoutGrid,
        keywords: "preferences columns kpi cards reset ui view display sync business display preferences",
        hint: "Personal",
        isPersonal: true,
      },
    ],
  },
  {
    id: "tax-currency",
    category: "Tax & currencies",
    shortLabel: "Tax & FX",
    description: "UAE FTA VAT compliance, tax rates, foreign exchange currencies, and lock date.",
    icon: Coins,
    items: [
      {
        id: "tax",
        title: "VAT registration",
        subtitle: "TRN, registration dates and default emirate",
        path: "/settings/tax",
        icon: ReceiptText,
        keywords: "vat tax uae trn registration emirate lock audit compliance fta uae vat settings",
        hint: "Tax & FX",
      },
      {
        id: "tax-codes",
        title: "Tax codes",
        subtitle: "VAT rates: standard, zero-rated, exempt, reverse charge",
        path: "/settings/tax?tab=codes",
        icon: Percent,
        keywords: "tax codes rate percent vat output input standard zero exempt reverse tax codes & rates",
        hint: "Tax & FX",
      },
      {
        id: "einvoicing",
        title: "E-invoicing",
        subtitle: "Provider, submission mode and e-invoice details",
        path: "/settings/tax?tab=einvoicing",
        icon: FileCode2,
        keywords: "einvoicing e-invoicing einvoice peppol pint asp provider fta mock submission electronic invoice",
        hint: "Tax & FX",
      },
      {
        id: "currencies",
        title: "Currencies",
        subtitle: "Currencies, exchange rates and FX gain/loss accounts",
        path: "/settings/currencies",
        icon: Coins,
        keywords: "currency currencies exchange rate fx foreign base rate aed usd eur cbuae currencies & fx rates",
        hint: "Tax & FX",
      },
      {
        id: "lock-date",
        title: "Lock date",
        subtitle: "Close past periods so they can't be changed",
        path: "/settings/opening-balances?tab=lock-date",
        icon: Lock,
        keywords: "lock date period closing financial lock prevent edits freeze period financial lock date",
        hint: "Closing",
        requiresAdmin: true,
      },
    ],
  },
  {
    id: "documents",
    category: "Documents & forms",
    shortLabel: "Documents",
    description: "Document numbering sequences, PDF templates, standard terms, and custom attributes.",
    icon: FileText,
    items: [
      {
        id: "numbering",
        title: "Document numbering",
        subtitle: "Prefix and next number for each document type",
        path: "/settings/numbering",
        icon: ListOrdered,
        keywords: "numbering prefix padding sequence invoice quote order bill receipt payment debit credit document numbering",
        hint: "Documents",
      },
      {
        id: "document-templates",
        title: "PDF templates",
        subtitle: "Layout, colours and wording of your PDFs",
        path: "/settings/document-templates",
        icon: FileText,
        keywords: "template pdf invoice print layout color modern classic statement html design paper letterhead document templates & pdf",
        hint: "Documents",
        requiresAdmin: true,
      },
      {
        id: "form-defaults",
        title: "Form defaults",
        subtitle: "Fields, notes and terms new documents start with",
        path: "/settings/form-defaults",
        icon: FileInput,
        keywords: "form defaults line toggles payment terms tax code notes terms discounts",
        hint: "Documents",
      },
      {
        id: "payment-terms",
        title: "Payment terms",
        subtitle: "Net 30, end of month and other due-date rules",
        path: "/settings/form-defaults?tab=payment-terms",
        icon: CalendarClock,
        keywords: "payment terms net 30 due date credit terms settlement",
        hint: "Documents",
      },
      {
        id: "units-of-measure",
        title: "Units of measure",
        subtitle: "Pieces, hours, kg, boxes and other units",
        path: "/settings/form-defaults?tab=units",
        icon: Ruler,
        keywords: "units of measure uom pcs kg hours boxes packaging",
        hint: "Documents",
      },
      {
        id: "custom-fields",
        title: "Custom fields",
        subtitle: "Extra fields on documents and records",
        path: "/settings/custom-fields",
        icon: ListPlus,
        keywords: "custom fields attributes metadata extra columns",
        hint: "Documents",
      },
    ],
  },
  {
    id: "communications",
    category: "Email & communications",
    shortLabel: "Email",
    description: "Send documents from your own mailbox and choose what customers receive.",
    icon: Mail,
    items: [
      {
        id: "email",
        title: "Email connection",
        subtitle: "Send documents from your own email address",
        path: "/settings/email",
        icon: Mail,
        keywords: "email smtp mail hostinger gmail google outlook microsoft zoho ses send server password connect test",
        hint: "Email",
        requiresAdmin: true,
      },
      {
        id: "email-templates",
        title: "Email templates",
        subtitle: "Subject and message for each document type",
        path: "/settings/email?tab=templates",
        icon: Mail,
        keywords: "email templates tokens customer invoice quote message subject body",
        hint: "Email",
      },
    ],
  },
  {
    id: "accounting",
    category: "Accounting & rules",
    shortLabel: "Accounting",
    description: "Opening balances, suspense reconciliation, and bank statement categorization.",
    icon: Scale,
    items: [
      {
        id: "opening-balances",
        title: "Opening balances",
        subtitle: "Starting balances when moving from another system",
        path: "/settings/opening-balances",
        icon: Scale,
        keywords: "opening balances suspense equity reconciliation ledger setup onboarding guided opening balances",
        hint: "Accounting",
      },
      {
        id: "bank-rules",
        title: "Bank rules",
        subtitle: "Categorize bank statement lines automatically",
        path: "/settings/bank-rules",
        icon: Wand2,
        keywords: "bank rules auto categorization matching automatic statement line rules reconciliation manager import bank rules & categorization",
        hint: "Banking",
      },
      {
        id: "approvals",
        title: "Approval rules",
        subtitle: "Which documents need approval, and above what amount",
        path: "/settings/users?tab=approvals",
        icon: ShieldCheck,
        keywords: "approval maker checker threshold spend limits permissions workflow approval rules & thresholds",
        hint: "Approvals",
      },
    ],
  },
  {
    id: "system",
    category: "Users & system",
    shortLabel: "Team & system",
    description: "User accounts, role permissions, activity logs, and system health.",
    icon: ShieldCheck,
    items: [
      {
        id: "profile",
        title: "My account",
        subtitle: "Your name, password and email signature",
        path: "/settings/profile",
        icon: UserRound,
        keywords: "profile user account password change security name credentials personal my profile & security",
        hint: "Personal",
        isPersonal: true,
      },
      {
        id: "users",
        title: "Users & permissions",
        subtitle: "Invite people and choose what they can do",
        path: "/settings/users",
        icon: ShieldCheck,
        keywords: "users members access roles permissions admin security invite users & access control",
        hint: "Admin",
        requiresAdmin: true,
      },
      {
        id: "activity-log",
        title: "Activity log",
        subtitle: "Who did what, and when",
        path: "/settings/activity-log",
        icon: History,
        keywords: "activity audit log history user trail tracking actions operations inspection activity & audit log",
        hint: "Audit",
        isPersonal: true,
      },
      {
        id: "activity-log-retention",
        title: "Activity log retention",
        subtitle: "How long activity is kept",
        path: "/settings/activity-log?tab=retention",
        icon: History,
        keywords: "activity log retention cleanup prune purge delete old audit history keep days",
        hint: "Audit",
        isPersonal: true,
        requiresAdmin: true,
      },
      {
        id: "system-health",
        title: "System health",
        subtitle: "Server, database and memory status",
        path: "/settings/system-health",
        icon: Activity,
        keywords: "system health diagnostics logs traces sentry memory database wal uptime system health & diagnostics",
        hint: "Diagnostics",
        requiresSuperAdmin: true,
      },
    ],
  },
];

export interface ResolvedSettingItem extends SettingEntry {
  href: string;
  groupId: string;
  groupCategory: string;
  groupShortLabel: string;
  badge?: string;
  tone?: SettingBadgeTone;
}

export interface ResolvedSettingGroup {
  id: string;
  category: string;
  shortLabel: string;
  description: string;
  icon: LucideIcon;
  items: ResolvedSettingItem[];
}

export function getVisibleSettingsGroups({
  businessId,
  vatRegistered = false,
  isAdmin = true,
  isSuperAdmin = false,
  hasSettingsModule = true,
}: {
  businessId: string;
  vatRegistered?: boolean;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  hasSettingsModule?: boolean;
}): ResolvedSettingGroup[] {
  const groups: ResolvedSettingGroup[] = [];

  for (const group of SETTINGS_GROUPS) {
    const items: ResolvedSettingItem[] = [];
    for (const item of group.items) {
      if (!hasSettingsModule && !item.isPersonal) continue;
      if (item.requiresAdmin && !isAdmin) continue;
      if (item.requiresSuperAdmin && !isSuperAdmin) continue;

      const resolved: ResolvedSettingItem = {
        ...item,
        href: `/b/${businessId}${item.path}`,
        groupId: group.id,
        groupCategory: group.category,
        groupShortLabel: group.shortLabel,
      };

      if (item.id === "tax") {
        resolved.badge = vatRegistered ? "VAT registered" : "Non-VAT";
        resolved.tone = vatRegistered ? "success" : "neutral";
      }

      items.push(resolved);
    }

    if (items.length > 0) {
      groups.push({
        id: group.id,
        category: group.category,
        shortLabel: group.shortLabel,
        description: group.description,
        icon: group.icon,
        items,
      });
    }
  }

  return groups;
}

export function getFlatSettingsItems(options: {
  businessId: string;
  vatRegistered?: boolean;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
  hasSettingsModule?: boolean;
}): ResolvedSettingItem[] {
  return getVisibleSettingsGroups(options).flatMap((group) => group.items);
}
