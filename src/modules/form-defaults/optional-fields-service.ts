import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

/** Whether optional form fields sit behind tick boxes (the default) or are always shown. */
export function getOptionalFieldsAsTickBoxes(businessId: string, userId: string): boolean {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite
    .prepare("SELECT optional_fields_as_tick_boxes AS on_ FROM business_accounting_settings WHERE id = 'default'")
    .get() as { on_: number } | undefined;
  return row ? Boolean(row.on_) : true;
}

export function setOptionalFieldsAsTickBoxes(businessId: string, userId: string, enabled: boolean) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite
    .prepare("UPDATE business_accounting_settings SET optional_fields_as_tick_boxes = ?, updated_at = ? WHERE id = 'default'")
    .run(enabled ? 1 : 0, new Date().toISOString());
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: "settings",
    entityId: "optional-fields",
    summary: enabled ? "Optional fields shown as tick boxes" : "Optional fields always shown",
    sqlite,
  });
}
