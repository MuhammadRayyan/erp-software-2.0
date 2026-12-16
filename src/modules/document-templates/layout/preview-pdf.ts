import { templateSettingsSchema, type TemplateSettings } from "../template-settings";

/**
 * The real PDF of unsaved template settings, printed on the sample document
 * of one document type (the same renderer as issued documents).
 */
export async function fetchPreviewPdf(businessId: string, documentType: string, settings: TemplateSettings, signal?: AbortSignal): Promise<Blob> {
  const parsed = templateSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Finish editing “${String(issue?.path.join(".") ?? "")}” to see the PDF`);
  }
  const response = await fetch(`/api/businesses/${businessId}/document-templates/preview-pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ documentType, settings: parsed.data }),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "The PDF could not be created");
  }
  return response.blob();
}
