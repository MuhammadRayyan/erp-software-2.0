"use client";

import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { ChevronDown, Paperclip, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatMajorMoney } from "@/core/format";
import { useActionPermission } from "@/components/permissions-provider";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { FormError } from "@/components/form-error";
import {
  type EmailTemplate,
  SUPPORTED_TEMPLATE_TYPES,
  DEFAULT_TEMPLATES,
  PAYMENT_TEXT,
  interpolateEmailTemplate,
  templateFieldsFor,
} from "../email-template-types";
import { saveEmailTemplateAction, resetEmailTemplateAction } from "../actions";
import { saveAnswer } from "@/lib/action-result";
import { documentEmailLabel } from "../email-document-labels";
import { defaultSignatureHtml, renderEmail, stripTemplateClosing, textToEmailHtml, type EmailStyle } from "../email-layout";
import { EmailStylePicker } from "./email-style-picker";
import { SignatureEditorCard } from "./signature-editor-card";


/** "Sales Invoice" → "Sales invoice" for labels (the name itself also seeds email text). */
function sentenceCase(name: string) {
  return name.charAt(0) + name.slice(1).toLowerCase();
}

/** Settings → Email → Templates: the look, the text for each document and the signature, beside the email as it will arrive. */
export function EmailTemplateManager({
  businessId,
  initialTemplates,
  currency = "AED",
  businessName = "Gulf Apex Trading Ltd",
  initialStyle,
  signatureHtml,
  logoUrl,
  signatureFooter,
  readOnly = false,
}: {
  businessId: string;
  initialTemplates: EmailTemplate[];
  currency?: string;
  businessName?: string;
  initialStyle: EmailStyle;
  /** Of the business; empty: its name under a greeting. */
  signatureHtml: string | null;
  logoUrl?: string | null;
  signatureFooter?: ReactNode;
  readOnly?: boolean;
}) {
  const [style, setStyle] = useState(initialStyle);
  const [signature, setSignature] = useState(signatureHtml ?? "");
  const otherCurrencies = useOtherCurrencies();
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [selectedType, setSelectedType] = useState<string>("sales-invoice");

  // Map of template_type -> { subject, body }
  const [templatesState, setTemplatesState] = useState<Record<string, { subject: string; body: string }>>(() => {
    const map: Record<string, { subject: string; body: string }> = {};
    for (const def of SUPPORTED_TEMPLATE_TYPES) {
      const found = initialTemplates.find(
        (t) => t.document_type === def.type || t.document_type === def.type.replace(/-/g, "_")
      );
      if (found) {
        map[def.type] = { subject: found.subject, body: found.body };
      } else {
        const fallback = DEFAULT_TEMPLATES[def.type] || {
          subject: `${def.name} {{document_number}} from {{business_name}}`,
          body: `Hello {{customer_name}},\n\nPlease find ${def.name} {{document_number}} attached.`,
        };
        map[def.type] = fallback;
      }
    }
    return map;
  });

  /** Where the cursor was last; null until somebody clicked into a text. */
  const [activeField, setActiveField] = useState<"subject" | "body" | null>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState("");
  const { ask, dialog: confirmDialog } = useConfirmDialog();

  const currentTemplate = templatesState[selectedType] || { subject: "", body: "" };
  const currentDef = SUPPORTED_TEMPLATE_TYPES.find((t) => t.type === selectedType);

  const sampleData: Record<string, string> = {
    customerName: "Acme Industrial Supplies LLC",
    documentNumber: ({ receipt: "REC-0042", "sales-quote": "SQ-0042", "sales-order": "SO-0042", "sales-proforma": "PF-0042", "purchase-proforma": "PPF-0042", "sales-credit-note": "CN-0042", "delivery-note": "DEL-0042", "purchase-quote": "PQ-0042", "purchase-order": "PO-0042", "debit-note": "DN-0042", "customer-statement": "STATEMENT" } as Record<string, string>)[selectedType] ?? "INV-0042",
    businessName,
    total: formatMajorMoney("12450", currency),
    balance: formatMajorMoney("12450", currency),
    documentDate: "15 Oct 2026",
    dueDate: "14 Nov 2026",
    paymentStatus: PAYMENT_TEXT.open(formatMajorMoney("12450", currency), "14 Nov 2026", false),
    currency,
  };
  const sampleInterpolation = interpolateEmailTemplate(currentTemplate, sampleData);

  function handleSubjectChange(value: string) {
    setTemplatesState((prev) => ({
      ...prev,
      [selectedType]: { ...prev[selectedType], subject: value },
    }));
  }

  function handleBodyChange(value: string) {
    setTemplatesState((prev) => ({
      ...prev,
      [selectedType]: { ...prev[selectedType], body: value },
    }));
  }

  /** Puts the field where the cursor was last, in the subject or the message. */
  function insertVariable(field: string) {
    const input = activeField === "subject" ? subjectRef.current : bodyRef.current;
    const text = currentTemplate[activeField ?? "body"];
    const start = (activeField && input?.selectionStart) ?? text.length;
    const next = `${text.slice(0, start)}${field}${text.slice((activeField && input?.selectionEnd) ?? start)}`;
    if (activeField === "subject") handleSubjectChange(next);
    else handleBodyChange(next);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + field.length, start + field.length);
    });
  }

  async function handleSave() {
    if (!currentTemplate.subject.trim()) {
      setError("Enter a subject.");
      return;
    }
    if (!currentTemplate.body.trim()) {
      setError("Enter a message.");
      return;
    }

    setSaving(true);
    setError("");
    const res = await saveAnswer(saveEmailTemplateAction(
      businessId,
      selectedType,
      currentTemplate.subject,
      currentTemplate.body
    ));
    setSaving(false);

    if (res.error) {
      setError(res.error);
      return;
    }

    toast.success("Template saved");
    router.refresh();
  }

  function handleReset() {
    ask({
      title: `Reset ${currentDef?.name || "email"} template?`,
      description: "Your changes to this template will be lost.",
      confirmLabel: "Reset template",
      tone: "warning",
      onConfirm: async () => {
        setResetting(true);
        setError("");
        try {
          const res = await saveAnswer(resetEmailTemplateAction(businessId, selectedType));
          if (res.error) {
            setError(res.error);
            throw new Error(res.error);
          }

          const fallback = DEFAULT_TEMPLATES[selectedType];
          if (fallback) {
            setTemplatesState((prev) => ({
              ...prev,
              [selectedType]: fallback,
            }));
          }

          toast.success("Template reset to default");
          router.refresh();
        } finally {
          setResetting(false);
        }
      },
    });
  }

  const attachment = selectedType.endsWith("statement") ? "Statement.pdf" : `${sampleData.documentNumber}.pdf`;
  // The editor leaves an empty paragraph behind: that is no signature.
  const signed = signature.replace(/<[^>]*>/g, "").trim() || /<img/i.test(signature) ? signature : defaultSignatureHtml(businessName);
  const previewHtml = renderEmail(style, {
    businessName,
    documentLabel: documentEmailLabel(selectedType),
    documentNumber: selectedType.endsWith("statement") ? undefined : sampleData.documentNumber,
    messageHtml: `${textToEmailHtml(stripTemplateClosing(sampleInterpolation.body))}${signed}`,
    attachmentName: attachment,
  });

  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <div className="space-y-5">
        <EmailStylePicker businessId={businessId} initialStyle={initialStyle} onChange={setStyle} readOnly={readOnly} />

        <section className="space-y-4 rounded-lg border border-border bg-surface-raised p-5 shadow-xs">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-52 flex-1 space-y-1.5">
              <Label htmlFor="email-template">Text for</Label>
              <Select
                id="email-template"
                ariaLabel="Email template"
                value={selectedType}
                onValueChange={(type) => {
                  setSelectedType(type);
                  setActiveField(null);
                  setError("");
                }}
                options={SUPPORTED_TEMPLATE_TYPES.map((t) => ({ value: t.type, label: sentenceCase(t.name) }))}
              />
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="secondary" disabled={!canEdit}>
                  Insert field <ChevronDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              {/* The cursor stays where the field went. */}
              <DropdownMenuContent align="end" className="w-52" onCloseAutoFocus={(event) => event.preventDefault()}>
                {templateFieldsFor(selectedType).filter((field) => otherCurrencies || field.key !== "{{currency}}").map((field) => (
                  <DropdownMenuItem key={field.key} onSelect={() => insertVariable(field.key)}>{field.label}</DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="subject" required>Subject</Label>
            <Input
              id="subject"
              ref={subjectRef}
              value={currentTemplate.subject}
              disabled={!canEdit}
              onChange={(e) => handleSubjectChange(e.target.value)}
              onFocus={() => setActiveField("subject")}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="body" required>Message</Label>
            <Textarea
              id="body"
              ref={bodyRef}
              rows={9}
              value={currentTemplate.body}
              disabled={!canEdit}
              onChange={(e) => handleBodyChange(e.target.value)}
              onFocus={() => setActiveField("body")}
              className="leading-relaxed"
            />
          </div>

          {error && <FormError message={error} />}
          <div className="flex items-center justify-between gap-2">
            <Button permission="edit" variant="ghost" size="sm" onClick={handleReset} disabled={resetting || saving} className="text-muted-foreground">
              <RotateCcw className="size-3.5" /> Reset to default
            </Button>
            <Button permission="edit" onClick={handleSave} loading={saving} disabled={resetting}>Save template</Button>
          </div>
        </section>

        <SignatureEditorCard
          businessId={businessId}
          kind="business"
          title="Business signature"
          description="Added under every new email. A team member’s own signature, if set, is used instead."
          initialHtml={signatureHtml}
          logoUrl={logoUrl}
          readOnly={readOnly}
          footer={signatureFooter}
          onChange={setSignature}
        />
      </div>

      <section aria-label="Preview" className="overflow-hidden rounded-lg border border-border bg-surface-raised shadow-xs lg:sticky lg:top-20">
        <div className="space-y-1 border-b border-border px-5 py-4">
          <div className="flex items-baseline justify-between gap-3">
            <p className="min-w-0 break-words font-semibold" data-email-subject="">{sampleInterpolation.subject || "(No subject)"}</p>
            <span className="shrink-0 text-xs text-muted-foreground">Example</span>
          </div>
          <p className="text-sm text-muted-foreground">{businessName} to {sampleData.customerName}</p>
        </div>
        <iframe title="Email preview" sandbox="" srcDoc={previewHtml} className="h-[34rem] w-full bg-white" />
        <p className="flex items-center gap-1.5 border-t border-border px-5 py-3 text-sm text-muted-foreground"><Paperclip className="size-4" aria-hidden="true" /> {attachment}</p>
      </section>
      {confirmDialog}
    </div>
  );
}
