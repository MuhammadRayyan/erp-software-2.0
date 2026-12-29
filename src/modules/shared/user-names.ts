import "server-only";

import { inArray } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";

/** The names of the people behind the ids on a record's history, in one query. Somebody who is gone has none. */
export function userNames(ids: readonly (string | null | undefined)[]): Map<string, string> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map();
  return new Map(getSystemDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted)).all().map((user) => [user.id, user.name]));
}
