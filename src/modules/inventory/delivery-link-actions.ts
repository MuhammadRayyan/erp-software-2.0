"use server";

import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, revalidateBusinessDocument } from "@/modules/documents/engine/document-action-helpers";
import { addDeliveriesToInvoice, listLinkableDeliveries, removeDeliveryFromInvoice, type DeliveryLinkKind, type LinkableDelivery } from "@/modules/documents/engine/delivery-links";

const PAGES = {
  "delivery-note": { module: "sales", invoices: "sales/invoices", deliveries: "sales/delivery-notes", orders: "sales/orders", label: "delivery notes" },
  "goods-receipt": { module: "purchases", invoices: "purchases/invoices", deliveries: "purchases/goods-receipts", orders: "purchases/orders", label: "goods receipts" },
} as const;
const kindSchema = z.enum(["delivery-note", "goods-receipt"]);
const idsSchema = z.array(z.string().min(1)).min(1).max(200);

const revalidate = (businessId: string, kind: DeliveryLinkKind, invoiceId: string, deliveryIds: readonly string[]) =>
  revalidateBusinessDocument(businessId, PAGES[kind].invoices, [invoiceId], [PAGES[kind].deliveries, ...deliveryIds.map((id) => `${PAGES[kind].deliveries}/${id}`), PAGES[kind].orders]);

export async function listLinkableDeliveriesAction(businessId: string, kind: DeliveryLinkKind, invoiceId: string, search: string): Promise<{ rows?: LinkableDelivery[]; more?: boolean; error?: string }> {
  try {
    kindSchema.parse(kind);
    const { user } = await requirePermission(businessId, PAGES[kind].module, "view");
    return listLinkableDeliveries(businessId, user.id, kind, invoiceId, z.string().max(200).parse(search));
  } catch (error) {
    return { error: actionErrorMessage(error, "The list could not be loaded. Try again.") };
  }
}

export async function addDeliveriesToInvoiceAction(businessId: string, kind: DeliveryLinkKind, invoiceId: string, deliveryIds: string[]): Promise<{ error?: string }> {
  try {
    kindSchema.parse(kind);
    const { user } = await requirePermission(businessId, PAGES[kind].module, "edit");
    const ids = idsSchema.safeParse(deliveryIds);
    if (!ids.success) return { error: `Tick up to 200 ${PAGES[kind].label}.` };
    addDeliveriesToInvoice(businessId, user.id, kind, invoiceId, ids.data);
    revalidate(businessId, kind, invoiceId, ids.data);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, `The ${PAGES[kind]?.label ?? "documents"} could not be added.`) };
  }
}

export async function removeDeliveryFromInvoiceAction(businessId: string, kind: DeliveryLinkKind, invoiceId: string, deliveryId: string): Promise<{ error?: string }> {
  try {
    kindSchema.parse(kind);
    const { user } = await requirePermission(businessId, PAGES[kind].module, "edit");
    removeDeliveryFromInvoice(businessId, user.id, kind, invoiceId, deliveryId);
    revalidate(businessId, kind, invoiceId, [deliveryId]);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "It could not be taken off. Try again.") };
  }
}
