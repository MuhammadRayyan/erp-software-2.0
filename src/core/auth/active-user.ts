import { getUserRow } from "@/core/db/access-rows";

/** Re-read account state: a valid cookie must not preserve access after suspension. */
export function assertActiveUser(userId: string) {
  const user = getUserRow(userId);
  if (!user || user.status === "suspended") throw new Error("ACCOUNT_ACCESS_DENIED: This account is unavailable.");
  return user;
}
