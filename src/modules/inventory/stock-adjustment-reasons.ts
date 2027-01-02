export const RETURNED_TO_SUPPLIER = "Returned to supplier";

/** What the form offers; the stored text is the reason itself. */
export const REASON_OPTIONS = [
  { value: "Stock count correction", label: "Stock count correction" },
  { value: "Damaged", label: "Damaged" },
  { value: RETURNED_TO_SUPPLIER, label: RETURNED_TO_SUPPLIER },
  { value: "Opening Balance", label: "Opening balance" },
  { value: "Other", label: "Other" },
];
