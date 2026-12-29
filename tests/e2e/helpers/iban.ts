/** A valid UAE IBAN nobody has used yet: one stands on a single account, and the specs share a business. */
export function freshIban() {
  const account = `033${Array.from({ length: 16 }, () => Math.floor(Math.random() * 10)).join("")}`;
  // The country as digits (A = 10, E = 14) and 00 behind it; what is missing to 98 is the check number.
  const check = 98n - BigInt(`${account}101400`) % 97n;
  return `AE${String(check).padStart(2, "0")}${account}`;
}
