"use client";

import { useRef, useState } from "react";
import { ImageIcon, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { IMAGE_ACCEPT, dataUrlBytes, formatKb, prepareImageUpload } from "@/lib/image-upload";
import { LOGO_IMAGE_UPLOAD } from "@/modules/email/email-image-limits";

/**
 * Company logo: upload an image (shrunk and stored with the business) or
 * paste a web address. Used on PDFs, document views and email signatures.
 */
export function LogoField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const uploaded = value.startsWith("data:image/");
  const [showUrl, setShowUrl] = useState(Boolean(value) && !uploaded);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        <Label htmlFor="logo-upload">Company logo</Label>
        <InfoTip label="About the company logo">
          Shown on PDFs, the document view and, if you add it, in email signatures. Large images are shrunk to keep
          documents and emails small.
        </InfoTip>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex h-20 w-40 items-center justify-center overflow-hidden rounded-md border border-dashed border-border-strong bg-surface">
          {value ? (
            // eslint-disable-next-line @next/next/no-img-element -- data URLs and arbitrary logo hosts
            <img src={value} alt="Company logo" className="max-h-full max-w-full object-contain p-1.5" />
          ) : (
            <ImageIcon className="size-6 text-muted-foreground" aria-hidden="true" />
          )}
        </div>
        <div className="space-y-2">
          <input
            ref={fileInput}
            id="logo-upload"
            type="file"
            accept={IMAGE_ACCEPT}
            className="sr-only"
            disabled={disabled}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              setBusy(true);
              setError("");
              const result = await prepareImageUpload(file, LOGO_IMAGE_UPLOAD);
              setBusy(false);
              if (!result.ok) setError(result.error);
              else {
                onChange(result.dataUrl);
                setShowUrl(false);
              }
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" disabled={disabled || busy} onClick={() => fileInput.current?.click()}>
              <Upload className="size-3.5" />
              {busy ? "Preparing…" : value ? "Replace logo" : "Upload logo"}
            </Button>
            {value ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => {
                  onChange("");
                  setError("");
                }}
              >
                <Trash2 className="size-3.5" />
                Remove
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {uploaded
              ? `Uploaded image · ${formatKb(dataUrlBytes(value))}`
              : `PNG, JPG, GIF or WebP, up to ${formatKb(LOGO_IMAGE_UPLOAD.maxBytes)}.`}
          </p>
        </div>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {showUrl ? (
        <div className="max-w-xl space-y-1.5">
          <Label htmlFor="logoUrl">Logo web address</Label>
          <Input
            id="logoUrl"
            type="url"
            placeholder="https://example.com/logo.png"
            value={uploaded ? "" : value}
            onChange={(event) => onChange(event.target.value)}
            disabled={disabled}
          />
        </div>
      ) : (
        !disabled && (
          <button
            type="button"
            className="text-xs font-medium text-primary hover:underline"
            onClick={() => setShowUrl(true)}
          >
            Use a web address instead
          </button>
        )
      )}
    </div>
  );
}
