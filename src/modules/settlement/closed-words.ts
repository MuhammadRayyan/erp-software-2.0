/** What became of the rest of an invoice that was paid a little less. Browser-safe. */
export const CLOSE_CHOICES = {
  customer: [{ value: "", label: "Still owed" }, { value: "bank_charge", label: "Bank charge" }, { value: "write_off", label: "Not worth chasing" }],
  supplier: [{ value: "", label: "Still owed" }, { value: "write_off", label: "Nothing more to pay" }],
} as const;

/** Above this, in the base currency, "Not worth chasing" asks once more. */
export const ASK_ABOVE_MINOR = 50_00;

export const closedText = (as: string | null | undefined) => (as === "bank_charge" ? "Bank charge" : "Small difference");

/** Why a receipt or payment that closed a rest can't come off an invoice. */
export const restMessage = (number: string, amount: string) => `${number} also closed ${amount} that wasn't paid. Choose "Still owed" on it first.`;
