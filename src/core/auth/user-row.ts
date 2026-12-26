import { cache } from "react";
import { eq } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";

/**
 * A user's account row. A page asks for the same one several times (session,
 * access to the business, its owner); while it renders, it is read once.
 * Routes and server actions read it again on every call.
 */
export const getUserRow = cache((userId: string) => getSystemDb().select().from(users).where(eq(users.id, userId)).get());
