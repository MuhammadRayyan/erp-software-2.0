import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who works in a business database right now. `getBusinessDb` notes it, so what
 * happens deep inside a save (a bill's entry that follows the cost of its stock,
 * the check of a closed month) knows the person without every function between
 * passing the id on. It follows one request and never reaches another; null in
 * work nobody is doing (background jobs).
 */
const store = new AsyncLocalStorage<{ userId: string | null }>();

export const setActor = (userId: string | null) => store.enterWith({ userId });
export const currentActor = (): string | null => store.getStore()?.userId ?? null;
