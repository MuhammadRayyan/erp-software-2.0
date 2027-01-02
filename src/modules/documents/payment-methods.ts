/**
 * How an invoice is paid, in the words people use: this list alone. The code
 * behind each is the one the e-invoice sends (UNCL4461, `payment-means.ts`).
 */
export const PAYMENT_METHODS = [
  { code: "10", name: "Cash" },
  { code: "30", name: "Bank transfer" },
  { code: "20", name: "Cheque" },
  { code: "21", name: "Bank draft" },
  { code: "49", name: "Direct debit" },
  { code: "54", name: "Credit card" },
  { code: "55", name: "Debit card" },
  { code: "68", name: "Online" },
] as const;

/** The choices of a form. `current`: code 1, which says nothing, is only listed where it was chosen before. */
export const paymentMethodOptions = (current?: string | null) => [
  ...PAYMENT_METHODS.map(({ code, name }) => ({ value: code as string, label: name as string })),
  ...(current === "1" ? [{ value: "1", label: "Not defined" }] : []),
];
