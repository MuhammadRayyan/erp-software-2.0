import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { formDefaults } from "@/core/db/business-schema";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { approvalsEnabled } from "@/modules/approvals/approvals-switch";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import {
  APPROVAL_QUEUE_PATH,
  EINVOICING_PATH,
  NAV_CUSTOMIZATION_FORM_TYPE,
  normalizeHiddenNavPaths,
  normalizeNavGroups,
  type NavCustomization,
} from "@/components/app-shell/nav-customization";

const DEFAULT_CUSTOMIZATION: NavCustomization = { hiddenPaths: [], groups: null };

/** The sidebar setup of a business: hidden items, and its own order and groups if it has any. */
export function getNavCustomization(businessId: string, userId: string): NavCustomization {
  const { db } = getBusinessDb(businessId, userId);
  const row = db
    .select()
    .from(formDefaults)
    .where(eq(formDefaults.formType, NAV_CUSTOMIZATION_FORM_TYPE))
    .get();
  if (!row) return DEFAULT_CUSTOMIZATION;
  try {
    const parsed = JSON.parse(row.payloadJson) as Partial<Record<keyof NavCustomization, unknown>> | null;
    return { hiddenPaths: normalizeHiddenNavPaths(parsed?.hiddenPaths), groups: normalizeNavGroups(parsed?.groups) };
  } catch {
    return DEFAULT_CUSTOMIZATION;
  }
}

/** Pages of something that is switched off: they are neither in the menu nor in its setup. */
export function switchedOffNavPaths(businessId: string, userId: string): string[] {
  return [
    ...(approvalsEnabled() ? [] : [APPROVAL_QUEUE_PATH]),
    ...(eInvoicingOn(businessId, userId) ? [] : [EINVOICING_PATH]),
  ];
}

/** What the sidebar leaves out: what the business hid, and what is switched off. */
export function getHiddenNavPaths(businessId: string, userId: string): string[] {
  return [...getNavCustomization(businessId, userId).hiddenPaths, ...switchedOffNavPaths(businessId, userId)];
}

/** Save the sidebar setup of a business in `form_defaults` without modifying user `FORM_TYPES`. */
export function saveNavCustomization(
  businessId: string,
  userId: string,
  raw: { hiddenPaths?: unknown; groups?: unknown } | null | undefined,
): NavCustomization {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const saved: NavCustomization = { hiddenPaths: normalizeHiddenNavPaths(raw?.hiddenPaths), groups: normalizeNavGroups(raw?.groups) };
  const payloadJson = JSON.stringify(saved);
  if (payloadJson.length > 16_384) {
    throw new Error("Navigation customization payload exceeds size limit.");
  }

  const { db, sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  const existing = db
    .select()
    .from(formDefaults)
    .where(eq(formDefaults.formType, NAV_CUSTOMIZATION_FORM_TYPE))
    .get();

  if (existing) {
    sqlite
      .prepare("UPDATE form_defaults SET payload_json = ?, updated_at = ? WHERE form_type = ?")
      .run(payloadJson, now, NAV_CUSTOMIZATION_FORM_TYPE);
  } else {
    sqlite
      .prepare("INSERT INTO form_defaults (id, form_type, payload_json, updated_at) VALUES (?, ?, ?, ?)")
      .run(randomUUID(), NAV_CUSTOMIZATION_FORM_TYPE, payloadJson, now);
  }

  recordActivity(businessId, { userId, action: "updated", entityType: "settings", entityId: "nav-customization", summary: "Customized the menu", sqlite });
  return saved;
}
