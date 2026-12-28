import test, { type TestContext } from "node:test";

/** Runs `work` with the approval process switched on; otherwise it is off, as in the app (approvals-switch.ts). */
export function withApprovals<T>(work: () => T): T {
  process.env.ERP_APPROVALS = "on";
  const off = () => { delete process.env.ERP_APPROVALS; };
  let result: T;
  try {
    result = work();
  } catch (error) {
    off();
    throw error;
  }
  if (result instanceof Promise) return result.finally(off) as T;
  off();
  return result;
}

/** A test of the approval process, which runs with it switched on. */
export const approvalTest = (name: string, work: (t: TestContext) => void | Promise<void>) => test(name, (t) => withApprovals(() => work(t)));
