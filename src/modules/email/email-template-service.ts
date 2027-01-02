import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { whatChanged } from "@/modules/activity-log/what-changed";

export * from "./email-template-types";
import {
  type EmailTemplate,
  SUPPORTED_TEMPLATE_TYPES,
  DEFAULT_TEMPLATES,
  isOldInvoiceText,
  unknownTemplateField,
} from "./email-template-types";

/** The invoice text nobody changed is the built-in one. */
const today = (row: EmailTemplate): EmailTemplate =>
  isOldInvoiceText(row.document_type.replace(/_/g, "-"), row.body) ? { ...row, body: DEFAULT_TEMPLATES["sales-invoice"].body } : row;

export function listEmailTemplates(businessId: string, userId: string): EmailTemplate[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  return (sqlite
    .prepare(
      `SELECT id, document_type, name, subject, body, created_at, updated_at
       FROM email_templates
       ORDER BY name ASC`
    )
    .all() as EmailTemplate[]).map(today);
}

export function getEmailTemplate(businessId: string, userId: string, documentType: string): EmailTemplate | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const snake = documentType.replace(/-/g, "_");
  const kebab = documentType.replace(/_/g, "-");
  const row = sqlite
    .prepare(
      `SELECT id, document_type, name, subject, body, created_at, updated_at
       FROM email_templates
       WHERE document_type = ? OR document_type = ?`
    )
    .get(snake, kebab) as EmailTemplate | undefined;
  return row ? today(row) : null;
}

export function saveEmailTemplate(
  businessId: string, userId: string,
  documentType: string,
  input: { subject: string; body: string; name?: string },
  verb: "Updated" | "Reset" = "Updated",
): EmailTemplate {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const unknown = unknownTemplateField(input.subject) ?? unknownTemplateField(input.body);
  if (unknown && !unknown.startsWith("{{")) throw new Error(`${unknown} would be sent as it stands. A field has two braces on each side: {{${unknown.replace(/[{}]/g, "").trim()}}}.`);
  if (unknown) throw new Error(`${unknown} is not a field, so it would be sent as it stands. Choose one under Insert field, or take it out.`);
  const { sqlite } = getBusinessDb(businessId, userId);
  const existing = getEmailTemplate(businessId, userId, documentType);
  const def = SUPPORTED_TEMPLATE_TYPES.find((t) => t.type === documentType || t.type === documentType.replace(/-/g, "_"));
  const name = input.name || def?.name || documentType;
  const now = new Date().toISOString();
  const logged = (template: EmailTemplate) => {
    recordActivity(businessId, {
      userId, action: "settings_changed", entityType: "email_template", entityId: template.document_type, entityNumber: name,
      summary: `${verb} the "${name}" email template: ${whatChanged([
        { label: "Subject", from: existing ? existing.subject : "as delivered", to: input.subject },
        { label: "Text", from: existing ? existing.body : "as delivered", to: input.body },
      ]) || "nothing changed"}`, sqlite,
    });
    return template;
  };

  if (existing) {
    sqlite.prepare(
      `UPDATE email_templates
       SET subject = ?, body = ?, name = ?, updated_at = ?
       WHERE id = ?`
    ).run(input.subject, input.body, name, now, existing.id);
    return logged(getEmailTemplate(businessId, userId, documentType)!);
  } else {
    const id = randomUUID();
    const docType = documentType.replace(/-/g, "_");
    sqlite.prepare(
      `INSERT INTO email_templates (id, document_type, name, subject, body, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, docType, name, input.subject, input.body, now, now);
    return logged(getEmailTemplate(businessId, userId, documentType)!);
  }
}

export function resetEmailTemplate(businessId: string, userId: string, documentType: string): EmailTemplate {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const defaults =
    DEFAULT_TEMPLATES[documentType] ||
    DEFAULT_TEMPLATES[documentType.replace(/_/g, "-")] ||
    DEFAULT_TEMPLATES[documentType.replace(/-/g, "_")] || {
      subject: `Document {{document_number}} from {{business_name}}`,
      body: `Hello {{customer_name}},\n\nPlease find document {{document_number}} attached.`,
    };
  const def = SUPPORTED_TEMPLATE_TYPES.find((t) => t.type === documentType || t.type === documentType.replace(/-/g, "_"));
  return saveEmailTemplate(businessId, userId, documentType, {
    subject: defaults.subject,
    body: defaults.body,
    name: def?.name || documentType,
  }, "Reset");
}

