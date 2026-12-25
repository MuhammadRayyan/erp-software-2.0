import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { randomUUID } from "node:crypto";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

export * from "./email-template-types";
import {
  type EmailTemplate,
  SUPPORTED_TEMPLATE_TYPES,
  DEFAULT_TEMPLATES,
} from "./email-template-types";

export function listEmailTemplates(businessId: string, userId: string): EmailTemplate[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite
    .prepare(
      `SELECT id, document_type, name, subject, body, created_at, updated_at
       FROM email_templates
       ORDER BY name ASC`
    )
    .all() as EmailTemplate[];
}

export function getEmailTemplate(businessId: string, userId: string, documentType: string): EmailTemplate | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const snake = documentType.replace(/-/g, "_");
  const kebab = documentType.replace(/_/g, "-");
  return (
    (sqlite
      .prepare(
        `SELECT id, document_type, name, subject, body, created_at, updated_at
         FROM email_templates
         WHERE document_type = ? OR document_type = ?`
      )
      .get(snake, kebab) as EmailTemplate | undefined) ?? null
  );
}

export function saveEmailTemplate(
  businessId: string, userId: string,
  documentType: string,
  input: { subject: string; body: string; name?: string },
  verb: "Updated" | "Reset" = "Updated",
): EmailTemplate {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const existing = getEmailTemplate(businessId, userId, documentType);
  const def = SUPPORTED_TEMPLATE_TYPES.find((t) => t.type === documentType || t.type === documentType.replace(/-/g, "_"));
  const name = input.name || def?.name || documentType;
  const now = new Date().toISOString();
  const logged = (template: EmailTemplate) => {
    recordActivity(businessId, {
      userId, action: "settings_changed", entityType: "email_template", entityId: template.document_type, entityNumber: name,
      summary: `${verb} the "${name}" email template`, sqlite,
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

