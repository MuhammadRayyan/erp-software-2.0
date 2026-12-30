import "server-only";

import { cache } from "react";
import { and, eq, ne, sql } from "drizzle-orm";
import { getSystemDb } from "./system";
import { businesses, memberships, users } from "./system-schema";

/*
 * The rows every permission check starts from. A page or a save checks access
 * dozens of times, and putting these queries together took longer than running
 * them, so they are prepared once per connection. They are still read on every
 * call; while a page renders, the same row is read once.
 */

type SystemDb = ReturnType<typeof getSystemDb>;

function prepareQueries(db: SystemDb) {
  return {
    user: db.select().from(users).where(eq(users.id, sql.placeholder("userId"))).prepare(),
    membership: db
      .select({ business: businesses, membership: memberships })
      .from(businesses)
      .innerJoin(memberships, and(eq(memberships.businessId, businesses.id), eq(memberships.userId, sql.placeholder("userId"))))
      .where(and(eq(businesses.id, sql.placeholder("businessId")), eq(businesses.archived, false), ne(businesses.status, "trash")))
      .prepare(),
    name: db.select({ name: businesses.name }).from(businesses).where(eq(businesses.id, sql.placeholder("businessId"))).prepare(),
  };
}

// The system connection is replaced now and then (connection-limits.ts); its queries go with it.
const prepared = new WeakMap<SystemDb, ReturnType<typeof prepareQueries>>();

function queries() {
  const db = getSystemDb();
  let own = prepared.get(db);
  if (!own) prepared.set(db, own = prepareQueries(db));
  return own;
}

/** A user's account row. */
export const getUserRow = cache((userId: string) => queries().user.get({ userId }));

/** A business that is neither archived nor in the trash, with this person's membership of it. */
export const getMembershipRow = cache((businessId: string, userId: string) => queries().membership.get({ businessId, userId }));

/** A business's name in the list of businesses, for work that runs for nobody in particular. */
export const getBusinessName = cache((businessId: string): string | null => queries().name.get({ businessId })?.name ?? null);
