"use client";

import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Download, ExternalLink, FileText, LoaderCircle, RotateCcw, Save } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { copyToClipboard } from "@/lib/clipboard";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { TYPE_LABELS } from "./template-labels";
import { saveDocumentTemplateSettingsAction } from "./actions";
import { settingsForDocumentType, withTypeWording, type TemplateSettings } from "./template-settings";
import { PAGE_MODEL, normalizeTemplateSettings } from "./layout/parts";
import { PRINT_FIELDS_VERSION, fieldLabel, fieldsAddedSince } from "./print-fields";
import { MarginFields } from "./layout/part-panels";
import { fetchPreviewPdf } from "./layout/preview-pdf";
import PageEditor from "./layout/page-editor";
import type { DocumentTemplateData } from "./types";
import { saveAnswer } from "@/lib/action-result";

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
  "{{supplyDate}}",
  "{{supplyDateLabel}}",
  "{{supplyEmirate}}",
  "{{deliveryNotes}}",
  "{{dueLabel}}",
  "{{dueDate}}",
  "{{revisedDate}}",
  "{{#each references}}",
  "{{this.label}}",
  "{{this.value}}",
  "{{/each}}",
  "{{customerLabel}}",
  "{{customerName}}",
  "{{customerAddress}}",
  "{{#each partyDetails}}",
  "{{this.label}}",
  "{{this.value}}",
  "{{/each}}",
  "{{customerTrn}}",
  "{{customerEmail}}",
  "{{customerPhone}}",
  "{{subjectLabel}}",
  "{{subject}}",
  "{{sectionsAbove}}",
  "{{#each lines}}",
  "{{this.description}}",
  "{{this.formattedDescription}}",
  "{{this.note}}",
  "{{this.quantity}}",
  "{{this.unit}}",
  "{{this.unitPrice}}",
  "{{this.discount}}",
  "{{this.tax}}",
  "{{this.amount}}",
  "{{/each}}",
  "{{sectionsBelow}}",
  "{{subtotal}}",
  "{{discountLabel}}",
  "{{discount}}",
  "{{taxableAmount}}",
  "{{tax}}",
  "{{total}}",
  "{{titleNote}}",
  "{{#each extraTotals}}",
  "{{this.label}}",
  "{{this.value}}",
  "{{/each}}",
  "{{#each creditNoteValues}}",
  "{{this.label}}",
  "{{this.value}}",
  "{{/each}}",
  "{{totalInWords}}",
  "{{foreignDetail}}",
  "{{reverseChargeNote}}",
  "{{notes}}",
  "{{terms}}",
  "{{formattedTerms}}",
  "{{consent.text}}",
  "{{consent.signer}}",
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
  <p>{{companyName}}<br />{{companyAddress}}{{#if sellerTrn}}<br />TRN: {{sellerTrn}}{{/if}}</p>
  <p><strong>{{customerLabel}}</strong><br />{{customerName}}<br />{{customerAddress}}{{#each partyDetails}}{{this.label}}: {{this.value}}<br />{{/each}}{{#if customerTrn}}<br />TRN: {{customerTrn}}{{/if}}</p>
  <p>Date: {{invoiceDate}}{{#if supplyDate}}<br />{{supplyDateLabel}}: {{supplyDate}}{{/if}}{{#if supplyEmirate}}<br />Place of supply: {{supplyEmirate}}{{/if}}{{#if dueDate}}<br />{{dueLabel}}: {{dueDate}}{{/if}}{{#each references}}<br />{{this.label}}: {{this.value}}{{/each}}</p>
  {{#if subject}}<p><strong>{{subjectLabel}}:</strong> {{subject}}</p>{{/if}}
  {{sectionsAbove}}
  <table>
    <thead><tr><th>Description</th><th class="right">Qty</th><th class="right">{{unitPriceLabel}}</th><th class="right">VAT</th><th class="right">{{amountLabel}}</th></tr></thead>
    <tbody>
      {{#each lines}}
      <tr><td>{{this.formattedDescription}}{{#if this.note}}<br /><small>{{this.note}}</small>{{/if}}</td><td class="right">{{this.quantity}} {{this.unit}}</td><td class="right">{{this.unitPrice}}</td><td class="right">{{this.tax}}</td><td class="right">{{this.amount}}{{#if this.baseAmount}}<br /><small>{{this.baseAmount}}</small>{{/if}}</td></tr>
      {{/each}}
    </tbody>
  </table>
  {{sectionsBelow}}
  <p class="right">{{#if discount}}Total before discount: {{subtotal}}<br />{{discountLabel}}: -{{discount}}<br />Total before VAT: {{taxableAmount}}{{else}}Total before VAT: {{subtotal}}{{/if}}<br />VAT: {{tax}}<br /><strong>Total: {{total}}</strong>{{#each extraTotals}}<br />{{this.label}}: {{this.value}}{{/each}}</p>
  {{#if creditNoteValues}}<p class="right">{{#each creditNoteValues}}{{this.label}}: {{this.value}}<br />{{/each}}</p>{{/if}}
  {{#if foreignDetail}}<p class="right"><small>{{foreignDetail}}</small></p>{{/if}}
  {{#if reverseChargeNote}}<p><small>{{reverseChargeNote}}</small></p>{{/if}}
  {{#if notes}}<p style="white-space: pre-line">{{notes}}</p>{{/if}}
  {{#if consent}}<p>{{consent.text}}</p><p style="margin-top: 48px">{{consent.signer}}: ____________________ &nbsp; Date: ____________</p>{{/if}}
  {{formattedTerms}}
</body>
</html>`;

/**
 * A template's edit page: one toolbar (where it is used, the document type
 * being previewed and worded, save), then the page editor, or for a custom
 * HTML template its code with a live PDF preview.
 */
export function TemplateEditor({
  businessId,
  templateId,
  templateName,
  initialSettings,
  previewTypes,
  profileLogoUrl = "",
  toolbarStart,
  sampleData = {},
  allDocuments = false,
  storedVersion,
}: {
  businessId: string;
  templateId: string;
  templateName: string;
  /** The stored template: shared look plus each document type's wording (typeWording). */
  initialSettings: TemplateSettings;
  /** Document types the template is used for, in order; the preview and wording switch between them. */
  previewTypes: string[];
  /** The business profile logo, used on PDFs when no logo is uploaded here. */
  profileLogoUrl?: string;
  /** Shown first in the toolbar (where the template is used). */
  toolbarStart?: React.ReactNode;
  /** Example document per type, drawn by the page editor. */
  sampleData?: Record<string, DocumentTemplateData & { invoiceTitle?: string; customerLabel?: string }>;
  /** The template is used for all documents (its Fields list shows every field). */
  allDocuments?: boolean;
  /** The page model and print-field version it was saved in: an older one is named on the first save. */
  storedVersion?: { pageModel: number; fieldsVersion: number };
}) {
  const router = useRouter();
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [upgraded, setUpgraded] = useState(false);
  // The editor works on one document type's view of the template (`settings`,
  // with that type's title and labels in the flat custom* fields); the other
  // types' wording waits in `otherWording` until the preview switches to them.
  const [stored] = useState(() => normalizeTemplateSettings(initialSettings));
  const [documentType, setDocumentType] = useState(previewTypes[0] ?? "sales-invoice");
  const [settings, setSettings] = useState<TemplateSettings>(() => settingsForDocumentType(stored, documentType));
  const [otherWording, setOtherWording] = useState<TemplateSettings["typeWording"]>(stored.typeWording ?? {});
  const compose = (current: TemplateSettings = settings, type: string = documentType) => withTypeWording({ ...current, typeWording: otherWording }, type);
  const [savedTemplate, setSavedTemplate] = useState<TemplateSettings>(() =>
    withTypeWording({ ...settingsForDocumentType(stored, documentType), typeWording: stored.typeWording ?? {} }, documentType),
  );
  const dirty = JSON.stringify(compose()) !== JSON.stringify(savedTemplate);
  useUnsavedChanges(dirty);
  const [saving, setSaving] = useState(false);
  // Changes when the settings are replaced from outside the page editor (its undo history restarts).
  const [resetKey, setResetKey] = useState(0);

  /** Shows another document type: keeps this type's wording and loads the next one's. */
  const switchDocumentType = (next: string) => {
    if (next === documentType) return;
    const full = compose();
    setOtherWording(full.typeWording);
    setSettings(settingsForDocumentType(full, next));
    setDocumentType(next);
    setResetKey((key) => key + 1);
  };

  function discard() {
    setOtherWording(savedTemplate.typeWording);
    setSettings(settingsForDocumentType(savedTemplate, documentType));
    setResetKey((key) => key + 1);
  }

  async function save() {
    setSaving(true);
    // Saved in the current print-field version (reading already gave fields added since their value).
    const full = { ...compose(), fieldsVersion: PRINT_FIELDS_VERSION };
    const result = await saveAnswer(saveDocumentTemplateSettingsAction(businessId, templateId, full));
    setSaving(false);
    if (result.error) {
      toast.error(result.error);
    } else {
      toast.success(`Template ${templateName} saved`);
      setSavedTemplate(full);
      setOtherWording(full.typeWording);
      setUpgraded(true);
      router.refresh();
    }
  }

  /** The first save of a template saved in an older page model or print-field version asks once, naming the fields added since. */
  function requestSave() {
    const older = !upgraded && settings.templateType !== "custom-html" && storedVersion && (storedVersion.pageModel < PAGE_MODEL || storedVersion.fieldsVersion < PRINT_FIELDS_VERSION);
    if (!older) return void save();
    const added = fieldsAddedSince(storedVersion.fieldsVersion).map((field) => `${fieldLabel(field, documentType)} ${field.existing ? "on" : "off"}`);
    ask({
      title: "Save in the current version?",
      description: `${added.length ? `New fields: ${added.join(", ")}. ` : ""}Saving stores this template in the current version; check the preview.`,
      confirmLabel: "Save template",
      tone: "warning",
      onConfirm: () => save(),
    });
  }

  const saveButton = (
    <Button size="sm" onClick={requestSave} disabled={saving || !dirty} className="gap-1.5">
      {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
      Save template
    </Button>
  );
  const sample = sampleData[documentType] ?? Object.values(sampleData)[0];

  return (
    <div className="space-y-6">
      {/* One toolbar: where the template is used, which document the preview and wording are for, save */}
      <div className="sticky top-16 z-30 -mx-1 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface/95 px-3 py-2.5 shadow-xs backdrop-blur">
        {toolbarStart}
        {previewTypes.length > 1 ? (
          <div className="flex items-center gap-1.5">
            <Label htmlFor="template-preview-type" className="whitespace-nowrap text-xs text-muted-foreground">
              Preview as
            </Label>
            <Select
              id="template-preview-type"
              size="sm"
              className="min-w-40"
              options={previewTypes.map((type) => ({ value: type, label: TYPE_LABELS[type] ?? type }))}
              value={documentType}
              onValueChange={(next) => next && switchDocumentType(next)}
              allowClear={false}
            />
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {dirty ? <span className="hidden text-xs text-muted-foreground sm:inline">Unsaved changes</span> : null}
          {dirty ? (
            <Button press variant="secondary" size="sm" onClick={discard}>
              Discard
            </Button>
          ) : null}
          {saveButton}
        </div>
      </div>

      {settings.templateType === "custom-html" ? (
        <CustomHtmlEditor key={resetKey} businessId={businessId} documentType={documentType} settings={settings} onSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))} />
      ) : sample ? (
        <PageEditor
          businessId={businessId}
          documentType={documentType}
          settings={settings}
          setSettings={setSettings}
          sample={sample}
          profileLogoUrl={profileLogoUrl}
          resetKey={resetKey}
          saveButton={saveButton}
          fieldTypes={allDocuments ? null : previewTypes}
        />
      ) : null}
      {confirmDialog}
    </div>
  );
}

/** A custom HTML template: its code (fields filled from the document), margins and the live PDF. */
function CustomHtmlEditor({
  businessId,
  documentType,
  settings,
  onSettings,
}: {
  businessId: string;
  documentType: string;
  settings: TemplateSettings;
  onSettings: (patch: Partial<TemplateSettings>) => void;
}) {
  const otherCurrencies = useOtherCurrencies();
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const area = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const blobRef = useRef<string | null>(null);
  useEffect(() => () => {
    if (blobRef.current) URL.revokeObjectURL(blobRef.current);
  }, []);

  // Live PDF of the unsaved code: printed 350 ms after the last change.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const blob = await fetchPreviewPdf(businessId, documentType, settings, controller.signal);
        const next = URL.createObjectURL(blob);
        if (blobRef.current) URL.revokeObjectURL(blobRef.current);
        blobRef.current = next;
        setBlobUrl(next);
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "The preview could not be created");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 350);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [businessId, documentType, settings, retry]);

  /** Puts a field at the cursor in the code box. */
  function insert(variable: string) {
    const element = area.current;
    const code = settings.customHtml ?? "";
    if (!element) return onSettings({ customHtml: code + variable });
    const start = element.selectionStart ?? code.length;
    const end = element.selectionEnd ?? code.length;
    onSettings({ customHtml: code.slice(0, start) + variable + code.slice(end) });
    requestAnimationFrame(() => {
      element.focus();
      element.setSelectionRange(start + variable.length, start + variable.length);
    });
  }

  async function copy(variable: string) {
    if (await copyToClipboard(variable)) {
      setCopied(variable);
      setTimeout(() => setCopied(null), 1800);
    } else {
      toast.error("Failed to copy to clipboard");
    }
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <section className="space-y-4 rounded-xl border border-border bg-surface p-4 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h3 className="text-sm font-semibold text-foreground">Custom HTML</h3>
            <InfoTip label="About custom HTML">
              Write the page as HTML. Fields such as {"{{invoiceNumber}}"} are filled in from the document; click one to insert it at the cursor. Images must be embedded; web links are blocked when the PDF is made.
            </InfoTip>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              if (!(settings.customHtml ?? "").trim()) return onSettings({ customHtml: STARTER_HTML });
              ask({
                title: "Replace your HTML with the sample?",
                description: "Your current custom HTML in the editor is replaced. Nothing changes until you save.",
                confirmLabel: "Use sample",
                tone: "warning",
                onConfirm: () => onSettings({ customHtml: STARTER_HTML }),
              });
            }}
          >
            Start from a sample
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5 rounded-lg border border-border bg-surface-muted/40 p-2">
          {HTML_VARIABLES.filter((variable) => otherCurrencies || variable !== "{{foreignDetail}}").map((variable) => (
            <button
              key={variable}
              type="button"
              onClick={() => insert(variable)}
              onContextMenu={(event) => {
                event.preventDefault();
                void copy(variable);
              }}
              title="Insert at cursor (right-click to copy)"
              className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:text-primary"
            >
              {copied === variable ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
              {variable}
            </button>
          ))}
        </div>
        <textarea
          ref={area}
          aria-label="Custom HTML"
          spellCheck={false}
          rows={18}
          value={settings.customHtml ?? ""}
          onChange={(event) => onSettings({ customHtml: event.target.value })}
          className="w-full rounded-md border border-border-strong bg-surface-muted p-3 font-mono text-xs text-foreground focus:ring-2 focus:ring-ring focus:outline-hidden"
        />
        <div className="space-y-2">
          <h4 className="text-xs font-semibold text-muted-foreground">Margins (pt)</h4>
          <MarginFields settings={settings} onSettings={onSettings} />
        </div>
      </section>

      <section className="sticky top-32 overflow-hidden rounded-xl border border-border bg-surface shadow-xs">
        <div className="flex items-center justify-between border-b border-border bg-surface-muted/60 px-4 py-2.5 text-xs">
          <span className="flex items-center gap-1.5 font-semibold text-foreground">
            Preview
            {loading ? <LoaderCircle className="size-3 animate-spin text-primary" /> : null}
          </span>
          <span className="flex items-center gap-3">
            <a href={blobUrl ?? undefined} target="_blank" rel="noreferrer" aria-disabled={!blobUrl} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50">
              <ExternalLink className="size-3" /> Open
            </a>
            <a href={blobUrl ?? undefined} download={`${documentType}-preview.pdf`} aria-disabled={!blobUrl} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground aria-disabled:pointer-events-none aria-disabled:opacity-50">
              <Download className="size-3" /> Download
            </a>
          </span>
        </div>
        <div className="relative flex min-h-[720px] items-center justify-center bg-surface-muted">
          {error ? (
            <div className="flex flex-col items-center p-8 text-center">
              <FileText className="mb-3 size-6 text-danger" />
              <p className="max-w-sm text-sm text-foreground">{error}</p>
              <Button variant="secondary" size="sm" className="mt-4 gap-1" onClick={() => setRetry((n) => n + 1)}>
                <RotateCcw className="size-3.5" /> Try again
              </Button>
            </div>
          ) : blobUrl ? (
            <object data={blobUrl} type="application/pdf" className="h-[720px] w-full" title="Preview" />
          ) : null}
        </div>
      </section>
      {confirmDialog}
    </div>
  );
}
