"use client";

import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { ChevronDown, Eye, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatMajorMoney } from "@/core/format";
import { useActionPermission } from "@/components/permissions-provider";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SegmentedControl } from "@/components/ui/segmented-control";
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


/** "Sales Invoice" → "Sales invoice" for labels (the name itself also seeds email text). */
function sentenceCase(name: string) {
  return name.charAt(0) + name.slice(1).toLowerCase();
}
export function EmailTemplateManager({
  businessId,
  initialTemplates,
  currency = "AED",
  businessName = "Gulf Apex Trading Ltd",
}: {
  businessId: string;
  initialTemplates: EmailTemplate[];
  currency?: string;
  businessName?: string;
}) {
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

  return (
    <div className="space-y-6">
      {/* Template Type Selector */}
      <SegmentedControl
        ariaLabel="Email template"
        size="md"
        value={selectedType}
        onValueChange={(type) => {
          setSelectedType(type);
          setActiveField(null);
          setError("");
        }}
        options={SUPPORTED_TEMPLATE_TYPES.map((t) => ({ value: t.type, label: sentenceCase(t.name) }))}
      />

      {error && <FormError message={error} />}

      <div className="grid items-start gap-8 lg:grid-cols-12">
        {/* Left Column: Template Editor (7 cols) */}
        <div className="space-y-5 lg:col-span-7">
          <div className="rounded-xl border border-border bg-surface p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-foreground">{currentDef ? sentenceCase(currentDef.name) : ""} email</h3>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="secondary" size="sm" disabled={!canEdit}>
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
                rows={10}
                value={currentTemplate.body}
                disabled={!canEdit}
                onChange={(e) => handleBodyChange(e.target.value)}
                onFocus={() => setActiveField("body")}
                className="font-mono text-xs leading-relaxed"
              />
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-border">
              <Button
                permission="edit"
                variant="ghost"
                size="sm"
                onClick={handleReset}
                disabled={resetting || saving}
                className="text-muted-foreground hover:text-danger gap-1 text-xs"
              >
                <RotateCcw className="size-3.5" /> Reset to default
              </Button>

              <Button permission="edit" onClick={handleSave} loading={saving} disabled={resetting}>
                <Save className="size-4" />
                Save template
              </Button>
            </div>
          </div>
        </div>

        {/* Right Column: Live Sample Preview (5 cols) */}
        <div className="lg:col-span-5">
          <div className="sticky top-6 rounded-xl border border-border bg-surface shadow-xs overflow-hidden">
            <div className="flex items-center justify-between border-b border-border bg-surface-muted/30 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Eye className="size-3.5 text-primary" />
                <span className="text-xs font-semibold text-foreground">Preview</span>
              </div>
              <span className="text-[11px] text-muted-foreground">Sample data</span>
            </div>

            <div className="p-4 space-y-4">
              <div>
                <span className="text-[10px] uppercase font-semibold text-muted-foreground block mb-0.5">
                  Subject
                </span>
                <div className="rounded-md border border-border bg-surface-muted/30 p-2.5 text-xs font-semibold text-foreground">
                  {sampleInterpolation.subject || "(Empty subject)"}
                </div>
              </div>

              <div>
                <span className="text-[10px] uppercase font-semibold text-muted-foreground block mb-0.5">
                  Message
                </span>
                <div className="rounded-md border border-border bg-surface-muted/20 p-3.5 text-xs text-foreground whitespace-pre-wrap leading-relaxed min-h-[220px]">
                  {sampleInterpolation.body || "(Empty body)"}
                </div>
              </div>

              <div className="rounded-lg bg-surface-muted/50 p-2.5 text-[11px] text-muted-foreground border border-border/50">
                The document PDF ({sampleData.documentNumber}.pdf) is attached to the email.
              </div>
            </div>
          </div>
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}
