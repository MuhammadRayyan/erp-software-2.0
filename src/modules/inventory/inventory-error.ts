import { actionErrorMessage } from "@/lib/action-result";

/** Like `actionErrorMessage` (internal codes such as "PERMISSION_DENIED:" stripped), with database constraint failures shown as `fallback`. */
export function inventoryErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  if (/SQLITE|UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint|NOT NULL constraint/i.test(error.message)) return fallback;
  return actionErrorMessage(error, fallback);
}
