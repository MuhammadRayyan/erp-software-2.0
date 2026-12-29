"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";

/** A step inside a sentence that is done at once, looking like the links beside it. `done`: the message afterwards. */
export function ActionLink({ action, done, children }: { action: () => Promise<{ error?: string }>; done: string; children: ReactNode }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function run() {
    setPending(true);
    const { error } = await saveAnswer(action());
    setPending(false);
    if (error) return toast.error(error);
    toast.success(done);
    broadcastLiveRefresh();
    router.refresh();
  }
  return <button type="button" disabled={pending} onClick={run} className="font-medium text-primary hover:underline disabled:opacity-50">{children}</button>;
}
