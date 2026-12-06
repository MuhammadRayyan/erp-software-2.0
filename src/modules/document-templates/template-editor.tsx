"use client";

import { useState, useEffect, useRef, useTransition, type ChangeEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  LoaderCircle,
  Eye,
  Save,
  RotateCcw,
  ExternalLink,
  Download,
  Palette,
  ImageIcon,
  FileText,
  LayoutGrid,
  Sparkles,
  Printer,
  Building2,
  Briefcase,
  Copy,
  Check,
  CreditCard,
  PenTool,
  Sliders,
  Type,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { copyToClipboard } from "@/lib/clipboard";
import { Callout } from "@/components/ui/callout";
import { InfoTip } from "@/components/ui/info-tip";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { IMAGE_ACCEPT, dataUrlBytes, formatKb, prepareImageUpload } from "@/lib/image-upload";
import { applyInvoiceDesignToAllAction, revertToSharedTemplateAction, saveTemplateSettingsAction } from "./actions";
import { defaultSettings, templateSettingsSchema, type TemplateSettings } from "./template-settings";
import type { TemplateSource } from "./template-service";

const TYPE_LABELS: Record<string, string> = {
  "sales-invoice": "Sales Invoice",
  "sales-quote": "Sales Quote",
  "sales-order": "Sales Order",
  "sales-credit-note": "Credit Note",
  "purchase-quote": "Purchase Quote",
  "purchase-order": "Purchase Order",
  "purchase-invoice": "Purchase Invoice",
  "debit-note": "Debit Note",
  "goods-receipt": "Goods Receipt",
  "delivery-note": "Delivery Note",
};

const FONT_OPTIONS = [
  { value: "Inter", label: "Inter (Clean & Modern)" },
  { value: "Roboto", label: "Roboto (Geometric)" },
  { value: "Open Sans", label: "Open Sans (Humanist)" },
  { value: "Lato", label: "Lato (Warm & Elegant)" },
];

const FONT_SIZE_OPTIONS = [
  { value: "small", label: "Small (fits more lines)" },
  { value: "normal", label: "Normal" },
  { value: "large", label: "Large (easier to read)" },
];

const COLOR_PRESETS = [
  { name: "Executive Navy", color: "#1e3a8a" },
  { name: "Modern Indigo", color: "#4f46e5" },
  { name: "Corporate Slate", color: "#334155" },
  { name: "Emerald Green", color: "#065f46" },
  { name: "Crimson Wine", color: "#991b1b" },
  { name: "Sleek Charcoal", color: "#18181b" },
  { name: "Sky Blue", color: "#0284c7" },
  { name: "Royal Purple", color: "#6b21a8" },
];

const WATERMARK_PRESETS = ["", "DRAFT", "PAID", "COPY", "ORIGINAL", "CONFIDENTIAL"];

const HTML_VARIABLES = [
  "{{companyName}}",
  "{{companyAddress}}",
  "{{companyEmail}}",
  "{{companyPhone}}",
  "{{companyWebsite}}",
  "{{sellerTrn}}",
  "{{logoUrl}}",
  "{{invoiceTitle}}",
  "{{invoiceNumber}}",
  "{{invoiceDate}}",
  "{{dueDate}}",
  "{{revisedDate}}",
  "{{customerLabel}}",
  "{{customerName}}",
  "{{customerAddress}}",
  "{{customerTrn}}",
  "{{customerEmail}}",
  "{{customerPhone}}",
  "{{subject}}",
  "{{#each lines}}",
  "{{this.description}}",
  "{{this.note}}",
  "{{this.quantity}}",
  "{{this.unit}}",
  "{{this.unitPrice}}",
  "{{this.discount}}",
  "{{this.tax}}",
  "{{this.amount}}",
  "{{/each}}",
  "{{subtotal}}",
  "{{discountLabel}}",
  "{{discount}}",
  "{{taxableAmount}}",
  "{{tax}}",
  "{{total}}",
  "{{totalInWords}}",
  "{{foreignDetail}}",
  "{{notes}}",
  "{{terms}}",
  "{{settings.primaryColor}}",
];

/** A complete, working starting point for a custom HTML design. */
const STARTER_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #1f2937; }
    h1 { color: {{settings.primaryColor}}; margin: 0 0 4px; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    th { text-align: left; border-bottom: 2px solid {{settings.primaryColor}}; padding: 6px 4px; }
    td { border-bottom: 1px solid #e5e7eb; padding: 6px 4px; }
    .right { text-align: right; }
  </style>
</head>
<body>
  {{#if logoUrl}}<img src="{{logoUrl}}" style="height: 48px" />{{/if}}
  <h1>{{invoiceTitle}} {{invoiceNumber}}</h1>
  <p>{{companyName}}<br />{{companyAddress}}<br />TRN: {{sellerTrn}}</p>
  <p><strong>{{customerLabel}}</strong><br />{{customerName}}<br />{{customerAddress}}</p>
  <p>Date: {{invoiceDate}} &middot; Due: {{dueDate}}</p>
  {{#if subject}}<p><strong>Subject:</strong> {{subject}}</p>{{/if}}
  <table>
    <thead><tr><th>Description</th><th class="right">Qty</th><th class="right">Price</th><th class="right">Amount</th></tr></thead>
    <tbody>
      {{#each lines}}
      <tr><td>{{this.description}}{{#if this.note}}<br /><small>{{this.note}}</small>{{/if}}</td><td class="right">{{this.quantity}} {{this.unit}}</td><td class="right">{{this.unitPrice}}</td><td class="right">{{this.amount}}</td></tr>
      {{/each}}
    </tbody>
  </table>
  <p class="right">Subtotal: {{subtotal}}<br />VAT: {{tax}}<br /><strong>Total: {{total}}</strong></p>
  {{#if notes}}<p>{{notes}}</p>{{/if}}
</body>
</html>`;

const TAB_KEYS = ["stationary", "style", "branding", "labels", "bank", "columns", "custom-html"] as const;

/** Upload limits per image. Together they stay under the 1 MB save limit. */
const IMAGE_LIMITS: Partial<Record<keyof TemplateSettings, { maxDimension: number; maxBytes: number }>> = {
  letterheadBackgroundUrl: { maxDimension: 1754, maxBytes: 300 * 1024 },
  logoUrl: { maxDimension: 800, maxBytes: 120 * 1024 },
  headerImageUrl: { maxDimension: 1600, maxBytes: 120 * 1024 },
  footerImageUrl: { maxDimension: 1600, maxBytes: 120 * 1024 },
  signatureImageUrl: { maxDimension: 600, maxBytes: 60 * 1024 },
  secondarySignatureImageUrl: { maxDimension: 600, maxBytes: 60 * 1024 },
};
/** All uploaded images together (the template is saved in one request). */
const IMAGE_BUDGET_BYTES = 650 * 1024;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function totalImageBytes(settings: TemplateSettings): number {
  return (Object.keys(IMAGE_LIMITS) as (keyof TemplateSettings)[]).reduce((sum, key) => {
    const value = settings[key];
    return sum + (typeof value === "string" && value.startsWith("data:") ? dataUrlBytes(value) : 0);
  }, 0);
}


type TabKey = (typeof TAB_KEYS)[number];

export function TemplateEditor({
  businessId,
  documentType,
  initialSettings,
  source = "default",
  profileLogoUrl = "",
}: {
  businessId: string;
  documentType: string;
  initialSettings: TemplateSettings;
  /** Whether this type has its own design or follows the Sales invoice design. */
  source?: TemplateSource;
  /** The business profile logo, used on PDFs when no logo is uploaded here. */
  profileLogoUrl?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [settings, setSettings] = useState<TemplateSettings>(initialSettings);
  const [savedSettings, setSavedSettings] = useState<TemplateSettings>(initialSettings);
  const dirty = JSON.stringify(settings) !== JSON.stringify(savedSettings);
  useUnsavedChanges(dirty);
  const requestedTab = searchParams.get("tab");
  const [activeTab, setActiveTabState] = useState<TabKey>(
    (TAB_KEYS as readonly string[]).includes(requestedTab ?? "") ? (requestedTab as TabKey) : "stationary",
  );
  // The open tab is kept in the address (?tab=) next to ?type=, like other tabbed settings.
  const setActiveTab = (next: TabKey) => {
    setActiveTabState(next);
    const params = new URLSearchParams(window.location.search);
    if (next === "stationary") params.delete("tab");
    else params.set("tab", next);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  };
  const [colorDraft, setColorDraft] = useState(initialSettings.primaryColor);
  const [imageError, setImageError] = useState<string | null>(null);
  const customHtmlRef = useRef<HTMLTextAreaElement>(null);
  // Remembers the page setup before switching to pre-printed paper, so switching back restores it.
  const beforePreprinted = useRef<Pick<TemplateSettings, "marginTop" | "marginBottom" | "hideDigitalHeader" | "hideDigitalFooter"> | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshKey, setRefreshKey] = useState<number>(0);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [copiedVar, setCopiedVar] = useState<string | null>(null);
  const [zoomHeight, setZoomHeight] = useState<number>(720);
  const [, startTransition] = useTransition();
  const { ask, dialog: confirmDialog } = useConfirmDialog();

  const typeLabel = TYPE_LABELS[documentType] || "Document";

  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  // Live preview of the unsaved design: re-rendered 350 ms after the last change.
  useEffect(() => {
    const parsed = templateSettingsSchema.safeParse(settings);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setPdfError(`Finish editing “${String(issue?.path.join(".") ?? "")}” to update the preview`);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      setPdfError(null);
      try {
        const response = await fetch(`/api/businesses/${businessId}/document-templates/preview-pdf`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ documentType, settings: parsed.data }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "The preview could not be created");
        }
        const blob = await response.blob();
        const nextUrl = URL.createObjectURL(blob);
        if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = nextUrl;
        setBlobUrl(nextUrl);
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setPdfError(err instanceof Error ? err.message : "The preview could not be created");
      } finally {
        if (!controller.signal.aborted) setPreviewLoading(false);
      }
    }, 350);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [businessId, documentType, settings, refreshKey]);

  const handleImageUpload = (key: keyof TemplateSettings) => async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImageError(null);
    const limits = IMAGE_LIMITS[key] ?? { maxDimension: 1600, maxBytes: 120 * 1024 };
    const result = await prepareImageUpload(file, limits);
    if (!result.ok) {
      setImageError(result.error);
      toast.error(result.error);
      return;
    }
    const nextTotal = totalImageBytes({ ...settings, [key]: result.dataUrl } as TemplateSettings);
    if (nextTotal > IMAGE_BUDGET_BYTES) {
      const message = `Images in this design would total ${formatKb(nextTotal)}; the limit is ${formatKb(IMAGE_BUDGET_BYTES)}. Remove or replace another image first.`;
      setImageError(message);
      toast.error(message);
      return;
    }
    update(key, result.dataUrl);
  };

  /** Switch letterhead mode; pre-printed paper hides the header and adds space, and switching back restores the earlier setup. */
  const switchLetterhead = (mode: TemplateSettings["letterheadMode"]) => {
    setSettings((prev) => {
      if (mode === prev.letterheadMode) return prev;
      if (mode === "preprinted") {
        beforePreprinted.current = {
          marginTop: prev.marginTop,
          marginBottom: prev.marginBottom,
          hideDigitalHeader: prev.hideDigitalHeader,
          hideDigitalFooter: prev.hideDigitalFooter,
        };
        return {
          ...prev,
          letterheadMode: mode,
          hideDigitalHeader: true,
          hideDigitalFooter: true,
          marginTop: Math.max(prev.marginTop ?? 40, 115),
          marginBottom: Math.max(prev.marginBottom ?? 40, 75),
        };
      }
      if (prev.letterheadMode === "preprinted") {
        const restore = beforePreprinted.current ?? {
          marginTop: defaultSettings.marginTop,
          marginBottom: defaultSettings.marginBottom,
          hideDigitalHeader: false,
          hideDigitalFooter: false,
        };
        beforePreprinted.current = null;
        return { ...prev, ...restore, letterheadMode: mode };
      }
      return { ...prev, letterheadMode: mode };
    });
  };

  /** Puts a variable at the cursor in the custom HTML box. */
  const insertVariable = (variable: string) => {
    const area = customHtmlRef.current;
    const current = settings.customHtml ?? "";
    if (!area) {
      update("customHtml", current + variable);
      return;
    }
    const start = area.selectionStart ?? current.length;
    const end = area.selectionEnd ?? current.length;
    update("customHtml", current.slice(0, start) + variable + current.slice(end));
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(start + variable.length, start + variable.length);
    });
  };

  const update = (key: keyof TemplateSettings, value: unknown) => {
    setSettings((prev) => ({ ...prev, [key]: value as never }));
  };

  const applyStarterPreset = (preset: (prev: TemplateSettings) => TemplateSettings) => {
    startTransition(() => {
      setSettings((prev) => {
        const next = preset(prev);
        setColorDraft(next.primaryColor);
        return next;
      });
      toast.success("Starting point applied. Save to keep it.");
    });
  };

  async function save() {
    setSaving(true);
    const result = await saveTemplateSettingsAction(businessId, documentType, settings);
    setSaving(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      toast.success(`${typeLabel} design saved`);
      setSavedSettings(settings);
      router.refresh();
    }
  }

  function handleReset() {
    ask({
      title: `Start from the built-in design?`,
      description: `All settings in the editor go back to the built-in design. Nothing changes until you save.`,
      confirmLabel: "Use built-in design",
      tone: "warning",
      onConfirm: () => {
        setSettings(defaultSettings);
        setColorDraft(defaultSettings.primaryColor);
        beforePreprinted.current = null;
        toast.info("Built-in design loaded. Save to keep it.");
      },
    });
  }

  function revertToShared() {
    ask({
      title: `Use the Sales invoice design for ${typeLabel}?`,
      description: `${typeLabel} stops using its own design and follows the Sales invoice design (its own title and labels stay standard).`,
      confirmLabel: "Use shared design",
      tone: "warning",
      onConfirm: async () => {
        const result = await revertToSharedTemplateAction(businessId, documentType);
        if (result.error) throw new Error(result.error);
        setSavedSettings(settings);
        toast.success(`${typeLabel} now follows the Sales invoice design.`);
        router.refresh();
      },
    });
  }

  function applyToAll() {
    ask({
      title: "Use this design for every document?",
      description:
        "Quotes, orders, credit notes, purchase documents and delivery notes drop their own designs and follow this one. Each keeps its own title and column labels.",
      confirmLabel: "Apply to all documents",
      tone: "warning",
      onConfirm: async () => {
        if (dirty) {
          const saved = await saveTemplateSettingsAction(businessId, documentType, settings);
          if (saved.error) throw new Error(saved.error);
          setSavedSettings(settings);
        }
        const result = await applyInvoiceDesignToAllAction(businessId);
        if (result.error) throw new Error(result.error);
        toast.success("Every document now uses this design.");
        router.refresh();
      },
    });
  }

  const copyVariable = async (v: string) => {
    const ok = await copyToClipboard(v);
    if (ok) {
      setCopiedVar(v);
      toast.success(`Copied ${v} to clipboard`);
      setTimeout(() => setCopiedVar(null), 1800);
    } else {
      toast.error("Failed to copy to clipboard");
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-surface p-4 shadow-xs">
        <div>
          <h2 className="text-base font-semibold text-foreground">{typeLabel} design</h2>
          <p className="text-xs text-muted-foreground">
            {dirty ? "You have unsaved changes. The preview shows them." : "Changes show in the preview straight away."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={handleReset}>
            <RotateCcw className="size-3.5 text-muted-foreground" />
            Built-in design
          </Button>
          {dirty ? (
            <Button press
              variant="secondary"
              size="sm"
              onClick={() => {
                setSettings(savedSettings);
                setColorDraft(savedSettings.primaryColor);
              }}
            >
              Discard
            </Button>
          ) : null}
          <Button permission={"save"} size="sm" onClick={save} disabled={saving || !dirty} className="gap-1.5">
            {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
            Save design
          </Button>
        </div>
      </div>

      {documentType === "sales-invoice" ? (
        <Callout tone="info" className="flex flex-wrap items-center justify-between gap-3">
          <span>This is the shared design: documents without a design of their own use it (with their own title and labels).</span>
          <Button variant="secondary" size="sm" onClick={applyToAll}>
            Apply to all documents
          </Button>
        </Callout>
      ) : source === "own" ? (
        <Callout tone="info" className="flex flex-wrap items-center justify-between gap-3">
          <span>{typeLabel} has its own design.</span>
          <Button variant="secondary" size="sm" onClick={revertToShared}>
            Use the Sales invoice design
          </Button>
        </Callout>
      ) : (
        <Callout tone="info">
          {source === "shared"
            ? `${typeLabel} follows the Sales invoice design. Saving here gives ${typeLabel} a design of its own.`
            : `${typeLabel} uses the built-in design. Saving here gives it a design of its own.`}
        </Callout>
      )}

      {/* 1-Click Starter Presets Bar */}
      <div className="rounded-xl border border-border bg-surface-muted/30 p-3.5">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-primary" />
            Starting points
          </span>
          <span className="text-[11px] text-muted-foreground">Sets layout and colours; your wording is kept</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <button
            type="button"
            onClick={() =>
              applyStarterPreset((prev) => ({
                ...prev,
                templateType: "modern",
                primaryColor: "#1e3a8a",
                letterheadMode: "digital",
                hideDigitalHeader: false,
                hideDigitalFooter: false,
                marginTop: 40,
                marginBottom: 40,
                marginLeft: 40,
                marginRight: 40,
                showSignatureBlock: true,
                signatureLayout: "dual",
                secondarySignatureLabel: "Prepared By",
                signatureLabel: "Authorized Signatory",
                showPaymentInstructions: true,
              }))
            }
            className="flex items-start gap-2.5 rounded-lg border border-border bg-surface p-2.5 text-left hover:border-primary hover:bg-primary/5 transition-all group"
          >
            <div className="rounded-md bg-info/10 p-2 text-info group-hover:scale-105 transition-transform">
              <Building2 className="size-4" />
            </div>
            <div>
              <p className="text-xs font-semibold text-foreground">Executive Corporate</p>
              <p className="text-[11px] text-muted-foreground line-clamp-1">Navy, dual signatures & bank details</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              applyStarterPreset((prev) => ({
                ...prev,
                templateType: "modern",
                primaryColor: "#334155",
                letterheadMode: "digital",
                hideDigitalHeader: false,
                hideDigitalFooter: false,
                marginTop: 36,
                marginBottom: 36,
                marginLeft: 36,
                marginRight: 36,
                showSignatureBlock: true,
                signatureLayout: "single",
                signatureLabel: "Authorized Signatory",
              }))
            }
            className="flex items-start gap-2.5 rounded-lg border border-border bg-surface p-2.5 text-left hover:border-primary hover:bg-primary/5 transition-all group"
          >
            <div className="rounded-md bg-foreground/10 p-2 text-foreground group-hover:scale-105 transition-transform">
              <Sparkles className="size-4" />
            </div>
            <div>
              <p className="text-xs font-semibold text-foreground">Clean Modern</p>
              <p className="text-[11px] text-muted-foreground line-clamp-1">Slate accents, balanced borders</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              {
                switchLetterhead("preprinted");
                applyStarterPreset((prev) => ({
                  ...prev,
                  templateType: "classic",
                  marginTop: 120,
                  marginBottom: 80,
                  marginLeft: 40,
                  marginRight: 40,
                  showSignatureBlock: true,
                  signatureLayout: "single",
                }));
              }
            }
            className="flex items-start gap-2.5 rounded-lg border border-border bg-surface p-2.5 text-left hover:border-primary hover:bg-primary/5 transition-all group"
          >
            <div className="rounded-md bg-warning/10 p-2 text-warning group-hover:scale-105 transition-transform">
              <Printer className="size-4" />
            </div>
            <div>
              <p className="text-xs font-semibold text-foreground">Pre-Printed Paper</p>
              <p className="text-[11px] text-muted-foreground line-clamp-1">For paper with your letterhead already printed</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() =>
              applyStarterPreset((prev) => ({
                ...prev,
                templateType: "minimal",
                primaryColor: "#4f46e5",
                letterheadMode: "digital",
                customDescriptionLabel: "Scope of Work / Service",
                customQuantityLabel: "Hours",
                customUnitPriceLabel: "Hourly Rate",
                customAmountLabel: "Line Total",
                customTotalLabel: "Total Amount Due",
                showSignatureBlock: true,
                signatureLayout: "single",
              }))
            }
            className="flex items-start gap-2.5 rounded-lg border border-border bg-surface p-2.5 text-left hover:border-primary hover:bg-primary/5 transition-all group"
          >
            <div className="rounded-md bg-indigo-500/10 p-2 text-indigo-600 dark:text-indigo-400 group-hover:scale-105 transition-transform">
              <Briefcase className="size-4" />
            </div>
            <div>
              <p className="text-xs font-semibold text-foreground">Service & Consulting</p>
              <p className="text-[11px] text-muted-foreground line-clamp-1">Columns named Hours and Hourly rate</p>
            </div>
          </button>
        </div>
      </div>

      {/* Main Split Layout */}
      <div className="grid items-start gap-8 lg:grid-cols-12">
        {/* Left Column: Controls (5 cols) */}
        <div className="space-y-6 lg:col-span-5">
          {/* Sections */}
          <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as TabKey)}>
            <TabsList aria-label="Design sections" className="flex h-auto w-full flex-wrap justify-start">
              <TabsTrigger value="stationary"><Printer className="size-3.5" />Letterhead & margins</TabsTrigger>
              <TabsTrigger value="style"><Palette className="size-3.5" />Style & Colors</TabsTrigger>
              <TabsTrigger value="branding"><ImageIcon className="size-3.5" />Logo & images</TabsTrigger>
              <TabsTrigger value="labels"><Type className="size-3.5" />Wording</TabsTrigger>
              <TabsTrigger value="bank"><CreditCard className="size-3.5" />Bank & signatures</TabsTrigger>
              <TabsTrigger value="columns"><LayoutGrid className="size-3.5" />Columns & extras</TabsTrigger>
              {settings.templateType === "custom-html" && (
                <TabsTrigger value="custom-html"><FileText className="size-3.5" />Custom HTML</TabsTrigger>
              )}
            </TabsList>
          </Tabs>

          {imageError ? <Callout tone="danger" role="alert">{imageError}</Callout> : null}

          {/* TAB 1: LETTERHEAD & PAPER SETUP */}
          {activeTab === "stationary" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Printer className="size-4 text-primary" />
                  Letterhead
                </h3>

                <div className="mt-3 grid grid-cols-1 gap-2.5">
                  <label
                    className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-all ${
                      settings.letterheadMode === "digital"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-surface-muted/40"
                    }`}
                  >
                    <input
                      type="radio"
                      name="letterheadMode"
                      checked={settings.letterheadMode === "digital"}
                      onChange={() => switchLetterhead("digital")}
                      className="mt-0.5 size-4 accent-primary"
                    />
                    <div>
                      <p className="text-xs font-medium text-foreground">Printed by the app (default)</p>
                      <p className="text-[11px] text-muted-foreground">
                        Your logo, company name, address and TRN are printed on every page.
                      </p>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-all ${
                      settings.letterheadMode === "preprinted"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-surface-muted/40"
                    }`}
                  >
                    <input
                      type="radio"
                      name="letterheadMode"
                      checked={settings.letterheadMode === "preprinted"}
                      onChange={() => switchLetterhead("preprinted")}
                      className="mt-0.5 size-4 accent-primary"
                    />
                    <div>
                      <p className="text-xs font-medium text-foreground">Pre-printed paper</p>
                      <p className="text-[11px] text-muted-foreground">
                        Leaves the header and footer empty and adds space, for paper that already has your letterhead.
                      </p>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-3 rounded-lg border p-3 cursor-pointer transition-all ${
                      settings.letterheadMode === "background"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:bg-surface-muted/40"
                    }`}
                  >
                    <input
                      type="radio"
                      name="letterheadMode"
                      checked={settings.letterheadMode === "background"}
                      onChange={() => switchLetterhead("background")}
                      className="mt-0.5 size-4 accent-primary"
                    />
                    <div>
                      <p className="text-xs font-medium text-foreground">Letterhead image</p>
                      <p className="text-[11px] text-muted-foreground">
                        An A4 image of your letterhead is placed behind every page.
                      </p>
                    </div>
                  </label>
                </div>

                {settings.letterheadMode === "background" && (
                  <div className="mt-4 space-y-2 rounded-lg border border-border/80 bg-surface-muted/30 p-3">
                    <Label htmlFor="letterheadBackgroundUrl" className="text-xs font-semibold">
                      Letterhead image (A4)
                    </Label>
                    <div className="flex gap-2">
                      <Input
                        id="letterheadBackgroundUrl"
                        type="file"
                        accept={IMAGE_ACCEPT}
                        onChange={handleImageUpload("letterheadBackgroundUrl")}
                        className="text-xs"
                      />
                      {settings.letterheadBackgroundUrl && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => update("letterheadBackgroundUrl", null)}
                        >
                          Clear
                        </Button>
                      )}
                    </div>
                    {settings.letterheadBackgroundUrl && (
                      <p className="text-[11px] text-success">
                        Letterhead image added ({formatKb(dataUrlBytes(settings.letterheadBackgroundUrl))}).
                      </p>
                    )}
                  </div>
                )}
              </section>

              {/* Page Margins / Safe Content Bounds */}
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Sliders className="size-4 text-primary" />
                  Margins
                  <InfoTip label="About margins">Space around the page content. Increase the top and bottom margins so text starts below a pre-printed or image letterhead.</InfoTip>
                </h3>

                <div className="mt-4 grid grid-cols-2 gap-4">
                  {([
                    ["marginTop", "Top", 300],
                    ["marginBottom", "Bottom", 300],
                    ["marginLeft", "Left", 150],
                    ["marginRight", "Right", 150],
                  ] as const).map(([key, label, max]) => {
                    const value = settings[key] ?? 40;
                    return (
                      <div key={key} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor={`${key}-number`} className="text-xs">{label}</Label>
                          <span className="text-[11px] text-muted-foreground tabular">{Math.round(value / 2.83)} mm</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            min={0}
                            max={max}
                            step={5}
                            value={value}
                            aria-label={`${label} margin`}
                            onChange={(e) => update(key, Number(e.target.value))}
                            className="w-full cursor-pointer accent-primary"
                          />
                          <Input
                            id={`${key}-number`}
                            type="number"
                            min={0}
                            max={max}
                            value={value}
                            onChange={(e) => update(key, Math.min(max, Math.max(0, Number(e.target.value) || 0)))}
                            className="h-8 w-20 text-xs tabular"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">Margins are in points (72 pt = 1 inch).</p>

                <div className="mt-4 pt-3 border-t border-border grid grid-cols-2 gap-3">
                  <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.hideDigitalHeader ?? false}
                      onChange={(e) => update("hideDigitalHeader", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Hide the company header
                  </label>

                  <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.hideDigitalFooter ?? false}
                      onChange={(e) => update("hideDigitalFooter", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Hide the footer
                  </label>
                </div>
              </section>
            </div>
          )}

          {/* TAB 2: STYLE & COLORS */}
          {activeTab === "style" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Layout</h3>

                <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(["modern", "classic", "minimal", "custom-html"] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => update("templateType", type)}
                      className={`flex flex-col items-center justify-center rounded-lg border p-3 text-center transition-all ${
                        settings.templateType === type
                          ? "border-primary bg-primary/10 text-primary font-semibold shadow-xs"
                          : "border-border text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                      }`}
                    >
                      <span className="text-xs">
                        {type === "modern" ? "Modern" : type === "classic" ? "Classic" : type === "minimal" ? "Minimal" : "Custom HTML"}
                      </span>
                      <span className="text-[10px] text-muted-foreground font-normal">
                        {type === "modern" && "Clean and bold"}
                        {type === "classic" && "Formal, boxed"}
                        {type === "minimal" && "Compact"}
                        {type === "custom-html" && "Advanced: your own code"}
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              {settings.templateType !== "custom-html" && (
                <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                  <h3 className="text-sm font-semibold text-foreground">Brand colour</h3>
                  <div className="mt-3 space-y-3">
                    <div className="flex items-center gap-3">
                      <input
                        type="color"
                        aria-label="Pick brand colour"
                        value={settings.primaryColor}
                        onChange={(e) => {
                          update("primaryColor", e.target.value);
                          setColorDraft(e.target.value);
                        }}
                        className="size-10 cursor-pointer rounded-lg border border-border bg-transparent p-0.5"
                      />
                      <div className="flex-1">
                        <Label htmlFor="primaryColor" className="text-xs">Colour code</Label>
                        <Input
                          id="primaryColor"
                          value={colorDraft}
                          onChange={(e) => {
                            const next = e.target.value.trim();
                            setColorDraft(next);
                            // Only complete codes reach the design, so the preview never breaks mid-typing.
                            if (HEX_COLOR.test(next)) update("primaryColor", next.toLowerCase());
                          }}
                          onBlur={() => {
                            if (!HEX_COLOR.test(colorDraft)) setColorDraft(settings.primaryColor);
                          }}
                          aria-invalid={!HEX_COLOR.test(colorDraft)}
                          placeholder="#1e3a8a"
                          className="mt-1 font-mono text-xs"
                        />
                        {!HEX_COLOR.test(colorDraft) ? (
                          <p className="mt-1 text-[11px] text-muted-foreground">Use 6 digits after #, e.g. #1e3a8a.</p>
                        ) : null}
                      </div>
                    </div>

                    <div>
                      <span className="text-xs text-muted-foreground">Suggestions</span>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {COLOR_PRESETS.map((preset) => (
                          <button
                            key={preset.color}
                            type="button"
                            onClick={() => {
                              update("primaryColor", preset.color);
                              setColorDraft(preset.color);
                            }}
                            className="flex items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-1 text-xs hover:border-primary transition-colors"
                          >
                            <span className="size-3 rounded-full" style={{ backgroundColor: preset.color }} />
                            {preset.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {settings.templateType !== "custom-html" && (
                <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                  <h3 className="text-sm font-semibold text-foreground">Text</h3>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="fontName" className="text-xs">Font</Label>
                      <Select
                        id="fontName"
                        ariaLabel="Font"
                        value={settings.fontName}
                        onValueChange={(value) => update("fontName", value as TemplateSettings["fontName"])}
                        options={FONT_OPTIONS}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="fontSize" className="text-xs">Text size</Label>
                      <Select
                        id="fontSize"
                        ariaLabel="Text size"
                        value={settings.fontSize ?? "normal"}
                        onValueChange={(value) => update("fontSize", value as TemplateSettings["fontSize"])}
                        options={FONT_SIZE_OPTIONS}
                      />
                    </div>
                  </div>
                </section>
              )}
            </div>
          )}

          {/* TAB 3: LOGO & BRANDING */}
          {activeTab === "branding" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Logo</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {settings.logoUrl
                    ? "This logo is used on these PDFs instead of the business profile logo."
                    : profileLogoUrl
                      ? "Using the logo from your business profile. Upload one here only if PDFs need a different logo."
                      : "No logo yet. Add one in Business profile (used everywhere) or upload one just for PDFs here."}
                </p>
                {!settings.logoUrl && profileLogoUrl ? (
                  <div className="mt-2 flex items-center gap-3 rounded-lg border border-border/60 bg-surface-muted/30 p-2.5">
                    {/* eslint-disable-next-line @next/next/no-img-element -- data URLs and arbitrary logo hosts */}
                    <img src={profileLogoUrl} alt="Business profile logo" className="h-10 max-w-[120px] object-contain" />
                    <a href={`/b/${businessId}/settings/business-profile`} className="text-xs font-medium text-primary hover:underline">
                      Change in Business profile
                    </a>
                  </div>
                ) : null}

                <div className="mt-3 space-y-3">
                  <div className="flex items-center gap-2">
                    <Input
                      id="logoUrl"
                      type="file"
                      accept={IMAGE_ACCEPT}
                      onChange={handleImageUpload("logoUrl")}
                      className="text-xs"
                    />
                    {settings.logoUrl && (
                      <Button type="button" variant="secondary" size="sm" onClick={() => update("logoUrl", null)}>
                        Clear
                      </Button>
                    )}
                  </div>

                  {settings.logoUrl && (
                    <div className="flex items-center gap-4 rounded-lg border border-border/60 bg-surface-muted/30 p-2.5">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={settings.logoUrl} alt="Logo preview" className="h-10 max-w-[120px] object-contain" />
                      <span className="text-xs text-muted-foreground">PDF logo · {formatKb(dataUrlBytes(settings.logoUrl))}</span>
                    </div>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Logo Alignment</Label>
                      <div className="flex gap-1.5">
                        {(["left", "center", "right"] as const).map((pos) => (
                          <button
                            key={pos}
                            type="button"
                            onClick={() => update("logoPosition", pos)}
                            className={`flex-1 rounded-md border py-1.5 text-xs font-medium capitalize transition-colors ${
                              (settings.logoPosition ?? "left") === pos
                                ? "border-primary bg-primary/10 text-primary"
                                : "border-border text-muted-foreground hover:bg-surface-muted"
                            }`}
                          >
                            {pos}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-xs">Logo Size</Label>
                      <div className="flex gap-1.5">
                        {(["small", "medium", "large"] as const).map((sz) => (
                          <button
                            key={sz}
                            type="button"
                            onClick={() => update("logoSize", sz)}
                            className={`flex-1 rounded-md border py-1.5 text-xs font-medium capitalize transition-colors ${
                              (settings.logoSize ?? "medium") === sz
                                ? "border-primary bg-primary/10 text-primary"
                                : "border-border text-muted-foreground hover:bg-surface-muted"
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Header and footer images</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Full-width images at the top or bottom of each page. Images are shrunk automatically; all images together can be up to {formatKb(IMAGE_BUDGET_BYTES)}.
                </p>

                <div className="mt-3 space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="headerImageUrl" className="text-xs">Header image</Label>
                    <div className="flex gap-2">
                      <Input
                        id="headerImageUrl"
                        type="file"
                        accept={IMAGE_ACCEPT}
                        onChange={handleImageUpload("headerImageUrl")}
                        className="text-xs"
                      />
                      {settings.headerImageUrl && (
                        <Button type="button" variant="secondary" size="sm" onClick={() => update("headerImageUrl", null)}>Clear</Button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="footerImageUrl" className="text-xs">Footer image</Label>
                    <div className="flex gap-2">
                      <Input
                        id="footerImageUrl"
                        type="file"
                        accept={IMAGE_ACCEPT}
                        onChange={handleImageUpload("footerImageUrl")}
                        className="text-xs"
                      />
                      {settings.footerImageUrl && (
                        <Button type="button" variant="secondary" size="sm" onClick={() => update("footerImageUrl", null)}>Clear</Button>
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Header and footer text</h3>
                <div className="mt-3 space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="headerText" className="text-xs">Tagline under your company name</Label>
                    <Input
                      id="headerText"
                      value={settings.headerText ?? ""}
                      onChange={(e) => update("headerText", e.target.value)}
                      placeholder="e.g. Authorized Distributor • ISO 9001 Certified"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="footerText" className="text-xs">Footer text</Label>
                    <Input
                      id="footerText"
                      value={settings.footerText ?? ""}
                      onChange={(e) => update("footerText", e.target.value)}
                      placeholder="Thank you for your business"
                      className="text-xs"
                    />
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: LABELS & WORDING */}
          {activeTab === "labels" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Type className="size-4 text-primary" />
                  Title and labels
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">Leave a box empty to use the standard wording. Only {typeLabel} uses this wording.</p>

                <div className="mt-3 space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="customDocumentTitle" className="text-xs">Document Title (e.g. TAX INVOICE)</Label>
                    <Input
                      id="customDocumentTitle"
                      value={settings.customDocumentTitle ?? ""}
                      onChange={(e) => update("customDocumentTitle", e.target.value)}
                      placeholder="Leave blank to use default (e.g. INVOICE)"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="customPartyLabel" className="text-xs">Party / Customer Label (e.g. BILL TO, CLIENT)</Label>
                    <Input
                      id="customPartyLabel"
                      value={settings.customPartyLabel ?? ""}
                      onChange={(e) => update("customPartyLabel", e.target.value)}
                      placeholder="Leave blank to use default (e.g. BILL TO)"
                      className="text-xs"
                    />
                  </div>
                </div>
              </section>

              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Column names</h3>

                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Description Column</Label>
                    <Input
                      value={settings.customDescriptionLabel ?? ""}
                      onChange={(e) => update("customDescriptionLabel", e.target.value)}
                      placeholder="Description"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">Quantity Column</Label>
                    <Input
                      value={settings.customQuantityLabel ?? ""}
                      onChange={(e) => update("customQuantityLabel", e.target.value)}
                      placeholder="Qty / Hours"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">Unit Price Column</Label>
                    <Input
                      value={settings.customUnitPriceLabel ?? ""}
                      onChange={(e) => update("customUnitPriceLabel", e.target.value)}
                      placeholder="Unit Price / Rate"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">Tax Column</Label>
                    <Input
                      value={settings.customTaxLabel ?? ""}
                      onChange={(e) => update("customTaxLabel", e.target.value)}
                      placeholder="Tax / VAT"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">Discount Column</Label>
                    <Input
                      value={settings.customDiscountLabel ?? ""}
                      onChange={(e) => update("customDiscountLabel", e.target.value)}
                      placeholder="Discount"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">Line Total Column</Label>
                    <Input
                      value={settings.customAmountLabel ?? ""}
                      onChange={(e) => update("customAmountLabel", e.target.value)}
                      placeholder="Amount / Total"
                      className="text-xs"
                    />
                  </div>

                  <div className="space-y-1 col-span-2">
                    <Label className="text-xs">Final Total Label</Label>
                    <Input
                      value={settings.customTotalLabel ?? ""}
                      onChange={(e) => update("customTotalLabel", e.target.value)}
                      placeholder="Total / Net Payable"
                      className="text-xs"
                    />
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 5: BANK & SIGNATURES */}
          {activeTab === "bank" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <CreditCard className="size-4 text-primary" />
                    Structured Bank Details & Remittance
                  </h3>
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showPaymentInstructions}
                      onChange={(e) => update("showPaymentInstructions", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Enable
                  </label>
                </div>

                {settings.showPaymentInstructions && (
                  <div className="mt-3 space-y-3 pt-3 border-t border-border">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">Bank Name</Label>
                        <Input
                          value={settings.bankName ?? ""}
                          onChange={(e) => update("bankName", e.target.value)}
                          placeholder="e.g. Emirates NBD"
                          className="text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">Account Name</Label>
                        <Input
                          value={settings.bankAccountName ?? ""}
                          onChange={(e) => update("bankAccountName", e.target.value)}
                          placeholder="e.g. Acme Corp LLC"
                          className="text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">Account Number</Label>
                        <Input
                          value={settings.bankAccountNumber ?? ""}
                          onChange={(e) => update("bankAccountNumber", e.target.value)}
                          placeholder="1234567890"
                          className="text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <Label className="text-xs">SWIFT / BIC Code</Label>
                        <Input
                          value={settings.bankSwiftBic ?? ""}
                          onChange={(e) => update("bankSwiftBic", e.target.value)}
                          placeholder="EBILAEADXXX"
                          className="text-xs"
                        />
                      </div>

                      <div className="space-y-1 col-span-2">
                        <Label className="text-xs">IBAN</Label>
                        <Input
                          value={settings.bankIban ?? ""}
                          onChange={(e) => update("bankIban", e.target.value)}
                          placeholder="AE070331234567890123456"
                          className="text-xs font-mono"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="paymentInstructions" className="text-xs">Additional Remittance Notes / Terms</Label>
                      <textarea
                        id="paymentInstructions"
                        rows={2}
                        value={settings.paymentInstructions ?? ""}
                        onChange={(e) => update("paymentInstructions", e.target.value)}
                        placeholder="Please quote invoice number on transfer reference."
                        className="w-full rounded-md border border-border bg-surface px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                )}
              </section>

              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <PenTool className="size-4 text-primary" />
                    Signature & Company Stamp Block
                  </h3>
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showSignatureBlock}
                      onChange={(e) => update("showSignatureBlock", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Enable
                  </label>
                </div>

                {settings.showSignatureBlock && (
                  <div className="mt-3 space-y-4 pt-3 border-t border-border">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Signature Layout</Label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => update("signatureLayout", "single")}
                          className={`flex-1 rounded-md border py-1.5 text-xs font-medium transition-colors ${
                            settings.signatureLayout === "single"
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border text-muted-foreground hover:bg-surface-muted"
                          }`}
                        >
                          Single Signatory
                        </button>
                        <button
                          type="button"
                          onClick={() => update("signatureLayout", "dual")}
                          className={`flex-1 rounded-md border py-1.5 text-xs font-medium transition-colors ${
                            settings.signatureLayout === "dual"
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border text-muted-foreground hover:bg-surface-muted"
                          }`}
                        >
                          Dual Signatories (Prepared By + Authorized By)
                        </button>
                      </div>
                    </div>

                    {settings.signatureLayout === "dual" && (
                      <div className="rounded-lg border border-border/80 bg-surface-muted/30 p-3 space-y-2">
                        <Label className="text-xs font-semibold">Left Signature: Prepared By / Checked By</Label>
                        <Input
                          value={settings.secondarySignatureLabel ?? "Prepared By"}
                          onChange={(e) => update("secondarySignatureLabel", e.target.value)}
                          placeholder="Prepared By"
                          className="text-xs"
                        />
                        <div className="flex gap-2">
                          <Input
                            type="file"
                            accept={IMAGE_ACCEPT}
                            onChange={handleImageUpload("secondarySignatureImageUrl")}
                            className="text-xs"
                          />
                          {settings.secondarySignatureImageUrl && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => update("secondarySignatureImageUrl", null)}
                            >
                              Clear
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="rounded-lg border border-border/80 bg-surface-muted/30 p-3 space-y-2">
                      <Label className="text-xs font-semibold">
                        {settings.signatureLayout === "dual" ? "Right Signature: Authorized Signatory" : "Authorized Signatory"}
                      </Label>
                      <Input
                        value={settings.signatureLabel ?? "Authorized Signatory"}
                        onChange={(e) => update("signatureLabel", e.target.value)}
                        placeholder="Authorized Signatory"
                        className="text-xs"
                      />
                      <div className="flex gap-2">
                        <Input
                          type="file"
                          accept={IMAGE_ACCEPT}
                          onChange={handleImageUpload("signatureImageUrl")}
                          className="text-xs"
                        />
                        {settings.signatureImageUrl && (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => update("signatureImageUrl", null)}
                          >
                            Clear
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 6: COLUMNS & BLOCKS */}
          {activeTab === "columns" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Columns and sections to show</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">Control which columns and blocks appear on {typeLabel} PDFs.</p>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showTaxColumn ?? true}
                      onChange={(e) => update("showTaxColumn", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Tax / VAT Column
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showDiscountColumn ?? true}
                      onChange={(e) => update("showDiscountColumn", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Discount Column
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showProjectColumn ?? false}
                      onChange={(e) => update("showProjectColumn", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Project Column
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showCustomerTrn ?? true}
                      onChange={(e) => update("showCustomerTrn", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Client / Supplier TRN
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showNotes ?? true}
                      onChange={(e) => update("showNotes", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Document Notes & Remarks
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showPaymentTerms ?? true}
                      onChange={(e) => update("showPaymentTerms", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Terms & Conditions
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showPageNumbers ?? true}
                      onChange={(e) => update("showPageNumbers", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Page Numbers (Page X of Y)
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showCompanyAddress ?? true}
                      onChange={(e) => update("showCompanyAddress", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Company Address
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showCompanyTrn ?? true}
                      onChange={(e) => update("showCompanyTrn", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Company TRN / Tax ID
                  </label>

                  <label className="flex items-center gap-2.5 text-xs text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.showCustomFields ?? true}
                      onChange={(e) => update("showCustomFields", e.target.checked)}
                      className="size-4 rounded accent-primary"
                    />
                    Custom Entity Fields
                  </label>
                </div>
              </section>

              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <h3 className="text-sm font-semibold text-foreground">Watermark</h3>
                <div className="mt-3 space-y-3">
                  <div className="space-y-1">
                    <Label htmlFor="watermarkText" className="text-xs">Watermark text</Label>
                    <Input
                      id="watermarkText"
                      value={settings.watermarkText ?? ""}
                      onChange={(e) => update("watermarkText", e.target.value)}
                      placeholder="e.g. DRAFT, COPY, CONFIDENTIAL"
                      className="text-xs"
                    />
                  </div>

                  <div>
                    <span className="text-xs text-muted-foreground">Watermark Presets</span>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {WATERMARK_PRESETS.map((preset) => (
                        <button
                          key={preset || "none"}
                          type="button"
                          onClick={() => update("watermarkText", preset)}
                          className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                            (settings.watermarkText ?? "") === preset
                              ? "border-primary bg-primary/10 text-primary font-medium"
                              : "border-border text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                          }`}
                        >
                          {preset || "None"}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 7: CUSTOM HTML */}
          {activeTab === "custom-html" && settings.templateType === "custom-html" && (
            <div className="space-y-4">
              <section className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    Custom HTML
                    <InfoTip label="About custom HTML">
                      Write the page as HTML with Handlebars placeholders such as {"{{invoiceNumber}}"}. Images must be embedded (data URLs);
                      web links are blocked when the PDF is made.
                    </InfoTip>
                  </h3>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (!(settings.customHtml ?? "").trim()) {
                        update("customHtml", STARTER_HTML);
                        return;
                      }
                      ask({
                        title: "Replace your HTML with the sample?",
                        description: "Your current custom HTML in the editor is replaced. Nothing changes until you save.",
                        confirmLabel: "Use sample",
                        tone: "warning",
                        onConfirm: () => update("customHtml", STARTER_HTML),
                      });
                    }}
                  >
                    Start from a sample
                  </Button>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">Click a placeholder to insert it where the cursor is.</p>

                <div className="mt-2.5 flex flex-wrap gap-1.5 p-2 rounded-lg bg-surface-muted/40 border border-border">
                  {HTML_VARIABLES.map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => insertVariable(v)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        void copyVariable(v);
                      }}
                      className="inline-flex items-center gap-1 rounded bg-surface border border-border px-1.5 py-0.5 text-[11px] font-mono text-muted-foreground hover:border-primary hover:text-primary transition-colors"
                      title="Insert at cursor (right-click to copy)"
                    >
                      {copiedVar === v ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
                      {v}
                    </button>
                  ))}
                </div>

                <textarea
                  ref={customHtmlRef}
                  id="customHtml"
                  aria-label="Custom HTML"
                  spellCheck={false}
                  rows={16}
                  value={settings.customHtml ?? ""}
                  onChange={(e) => update("customHtml", e.target.value)}
                  placeholder="<!DOCTYPE html><html><body><h1>{{invoiceNumber}}</h1>...</body></html>"
                  className="mt-3 w-full rounded-md border border-border-strong bg-surface-muted p-3 font-mono text-xs text-foreground focus:outline-hidden focus:ring-2 focus:ring-ring"
                />
              </section>
            </div>
          )}
        </div>

        {/* Right Column: Live PDF Canvas Preview (7 cols) */}
        <div className="lg:col-span-7 sticky top-6">
          <div className="rounded-xl border border-border bg-surface shadow-xs overflow-hidden">
            {/* Header Toolbar */}
            <div className="flex items-center justify-between border-b border-border bg-surface-muted/60 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Eye className="size-3.5 text-primary" />
                  Preview
                </span>
                {previewLoading ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-primary font-medium">
                    <LoaderCircle className="size-3 animate-spin" /> Updating…
                  </span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">{dirty ? "Unsaved changes" : "Saved design"}</span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {/* Zoom Preset Toggles */}
                <div className="flex items-center rounded-md border border-border bg-surface p-0.5 mr-1" role="group" aria-label="Preview size">
                  <button
                    type="button"
                    onClick={() => setZoomHeight(560)}
                    className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                      zoomHeight === 560 ? "bg-primary text-primary-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    S
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoomHeight(720)}
                    className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                      zoomHeight === 720 ? "bg-primary text-primary-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    M
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoomHeight(960)}
                    className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                      zoomHeight === 960 ? "bg-primary text-primary-foreground font-semibold" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    L
                  </button>
                </div>

                {/* Both use the preview on screen, including unsaved changes. */}
                <a
                  href={blobUrl ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  aria-disabled={!blobUrl}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-xs text-muted-foreground hover:bg-surface-muted hover:text-foreground transition-colors aria-disabled:pointer-events-none aria-disabled:opacity-50"
                  title="Open this preview in a new tab"
                >
                  <ExternalLink className="size-3" />
                  Open
                </a>

                <a
                  href={blobUrl ?? undefined}
                  download={`${documentType}-preview.pdf`}
                  aria-disabled={!blobUrl}
                  className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-xs text-muted-foreground hover:bg-surface-muted hover:text-foreground transition-colors aria-disabled:pointer-events-none aria-disabled:opacity-50"
                  title="Download this preview"
                >
                  <Download className="size-3" />
                  Download
                </a>
              </div>
            </div>

            {/* Embedded Native PDF Viewer */}
            <div
              className="relative w-full bg-surface-muted flex flex-col items-center justify-center transition-all duration-200"
              style={{ minHeight: `${zoomHeight}px` }}
            >
              {previewLoading && !blobUrl && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-surface/85 backdrop-blur-xs">
                  <LoaderCircle className="size-8 animate-spin text-primary" />
                  <p className="mt-3 text-sm font-medium text-foreground">Creating the preview…</p>
                </div>
              )}

              {pdfError ? (
                <div className="flex flex-col items-center justify-center p-8 text-center">
                  <div className="rounded-full bg-danger/10 p-3 text-danger mb-3">
                    <FileText className="size-6" />
                  </div>
                  <h4 className="text-sm font-semibold text-foreground">The preview couldn&apos;t be updated</h4>
                  <p className="mt-1 max-w-sm text-xs text-muted-foreground">{pdfError}.</p>
                  <div className="mt-4 flex gap-2">
                    <Button variant="secondary" size="sm" onClick={() => setRefreshKey(Date.now())}>
                      <RotateCcw className="size-3.5 mr-1" /> Try again
                    </Button>
                  </div>
                </div>
              ) : blobUrl ? (
                <object
                  data={blobUrl}
                  type="application/pdf"
                  className="w-full transition-all duration-200"
                  style={{ height: `${zoomHeight}px` }}
                  title={`${typeLabel} preview`}
                >
                  <iframe
                    src={blobUrl}
                    className="w-full border-0 transition-all duration-200"
                    style={{ height: `${zoomHeight}px` }}
                    title={`${typeLabel} preview`}
                  >
                    <div className="p-8 text-center">
                      <p className="text-sm text-muted-foreground">PDF preview not supported directly in this frame.</p>
                      <a
                        href={blobUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 text-primary hover:underline text-xs inline-block"
                      >
                        Click here to open PDF
                      </a>
                    </div>
                  </iframe>
                </object>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}
