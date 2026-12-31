import type { SupplierInput } from "./supplier-input";

/** A supplier added from elsewhere on the page (e.g. from an uploaded bill), for open forms to select. */
export const SUPPLIER_CREATED_EVENT = "erp:supplier-created";

export type SupplierCreatedDetail = {
  supplier: ReturnType<typeof createdSupplier>;
  /** The bill shows a due date: it stays. Else the supplier's terms count. */
  keepDueDate: boolean;
};

/** The new supplier as the forms list it: with all that the due date and the default tax go by. */
export const createdSupplier = (id: string, values: SupplierInput) => ({
  id,
  name: values.name,
  isActive: true,
  paymentTermsDays: Number(values.paymentTermsDays ?? 0),
  paymentTermsId: values.paymentTermsId || null,
  defaultCurrencyCode: values.defaultCurrencyCode || null,
  countryCode: values.countryCode?.trim() || null,
  trn: values.trn?.trim() || null,
});

export function announceSupplierCreated(detail: SupplierCreatedDetail) {
  window.dispatchEvent(new CustomEvent<SupplierCreatedDetail>(SUPPLIER_CREATED_EVENT, { detail }));
}
