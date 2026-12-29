/** A supplier added from elsewhere on the page (e.g. from an uploaded bill), for open forms to select. */
export const SUPPLIER_CREATED_EVENT = "erp:supplier-created";

export type SupplierCreatedDetail = { id: string; name: string; paymentTermsDays: number | null; paymentTermsId: string | null; defaultCurrencyCode: string | null };

export function announceSupplierCreated(detail: SupplierCreatedDetail) {
  window.dispatchEvent(new CustomEvent<SupplierCreatedDetail>(SUPPLIER_CREATED_EVENT, { detail }));
}
