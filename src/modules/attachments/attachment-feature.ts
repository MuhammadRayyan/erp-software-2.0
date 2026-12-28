import "server-only";

import { assertAccountFeature } from "@/core/permissions/permissions";
import type { AttachmentFeatureKey } from "./attachment-documents";

/**
 * Refuses when the account has the document's Attachments feature switched
 * off. Each key is spelled out so scripts/check-permissions.mjs can see which
 * features the attachment commands check.
 */
export function assertAttachmentsFeature(businessId: string, userId: string, feature: AttachmentFeatureKey) {
  if (feature === "sales.attachments") assertAccountFeature(businessId, userId, "sales.attachments");
  else if (feature === "purchases.attachments") assertAccountFeature(businessId, userId, "purchases.attachments");
  else if (feature === "accounting.attachments") assertAccountFeature(businessId, userId, "accounting.attachments");
  else if (feature === "payroll.attachments") assertAccountFeature(businessId, userId, "payroll.attachments");
  else assertAccountFeature(businessId, userId, "inventory.attachments");
}
