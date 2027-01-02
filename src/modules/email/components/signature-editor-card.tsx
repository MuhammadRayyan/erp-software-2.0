"use client";

import { saveAnswer } from "@/lib/action-result";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { RichTextEditor } from "@/components/ui/rich-text-editor-lazy";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { saveBusinessSignatureAction, savePersonalSignatureAction } from "../email-signature-actions";
import { EMBEDDED_IMAGE_LIMITS, SIGNATURE_IMAGE_UPLOAD } from "../email-image-limits";

/**
 * Edits one email signature (the business's or the signed-in user's). The
 * signature is added under new messages in the compose window.
 */
export function SignatureEditorCard({
  businessId,
  kind,
  title,
  description,
  initialHtml,
  logoUrl,
  readOnly = false,
  footer,
  onChange,
}: {
  businessId: string;
  kind: "business" | "personal";
  title: string;
  /** Shown behind an info icon beside the title. */
  description?: string;
  initialHtml: string | null;
  logoUrl?: string | null;
  readOnly?: boolean;
  footer?: ReactNode;
  /** What is in the editor, for a preview beside it. */
  onChange?: (html: string) => void;
}) {
  const [saved, setSaved] = useState(initialHtml ?? "");
  const [html, setTyped] = useState(initialHtml ?? "");
  const setHtml = (next: string) => { setTyped(next); onChange?.(next); };
  const [editorKey, setEditorKey] = useState(0);
  const [pending, startTransition] = useTransition();
  const dirty = html !== saved;
  useUnsavedChanges(dirty);

  const save = (value: string) => {
    startTransition(async () => {
      const action = kind === "business" ? saveBusinessSignatureAction : savePersonalSignatureAction;
      const res = await saveAnswer(action(businessId, value));
      if (res.error) {
        toast.error("Signature not saved.", { description: res.error });
        return;
      }
      const next = res.signatureHtml ?? "";
      setSaved(next);
      setHtml(next);
      setEditorKey((key) => key + 1);
      toast.success(next ? "Signature saved" : "Signature removed");
    });
  };

  return (
    <section className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs sm:p-6">
      <div className="flex items-center gap-1.5">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        {description ? <InfoTip label={`About ${title.toLowerCase()}`}>{description}</InfoTip> : null}
      </div>
      <div className="mt-4 max-w-2xl">
        <RichTextEditor
          key={editorKey}
          id={`${kind}-signature`}
          ariaLabel={title}
          defaultValue={saved}
          onChange={setHtml}
          minHeightClass="min-h-28"
          disabled={readOnly}
          suggestedImage={logoUrl && /^(https?:\/\/|data:image\/)/i.test(logoUrl) ? { label: "Insert company logo", src: logoUrl } : null}
          imageUpload={readOnly ? null : { ...SIGNATURE_IMAGE_UPLOAD, maxImages: EMBEDDED_IMAGE_LIMITS.maxImages }}
        />
        {!readOnly ? (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {saved ? (
              <Button variant="ghost" onClick={() => save("")} disabled={pending}>
                Remove signature
              </Button>
            ) : null}
            {dirty ? (
              <Button press
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setHtml(saved);
                  setEditorKey((key) => key + 1);
                }}
              >
                Discard
              </Button>
            ) : null}
            <Button onClick={() => save(html)} loading={pending} disabled={!dirty}>
              Save signature
            </Button>
          </div>
        ) : null}
        {footer ? <div className="mt-4 text-sm text-muted-foreground">{footer}</div> : null}
      </div>
    </section>
  );
}
