"use client";

import type { ReactNode } from "react";
import { History, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { formatDate } from "@/core/format";
import type { Unfinished } from "@/hooks/use-unfinished";

function Row({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <span className="text-foreground">{text}</span>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

/**
 * Above the form (`useUnfinished`, `useSaveForm`): offers the text it was left
 * with, and names what somebody else changed too, with the choice between both.
 */
export function UnfinishedBanner({ unfinished }: { unfinished: Unfinished }) {
  const { savedAt, clash } = unfinished;
  if (clash) {
    return (
      <Callout tone="warning" icon={Users} role="alert" className="no-print mb-4">
        <Row text={`Somebody else also changed: ${clash.names.join(", ")}. The form shows theirs.`}>
          <Button press type="button" size="sm" variant="secondary" onClick={clash.useMine}>
            Use mine
          </Button>
          <Button press type="button" size="sm" variant="ghost" onClick={clash.close}>
            Keep theirs
          </Button>
        </Row>
      </Callout>
    );
  }
  if (savedAt === null) return null;
  return (
    <Callout tone="info" icon={History} role="status" className="no-print mb-4">
      <Row text={`You left this form unfinished at ${formatDate(new Date(savedAt).toISOString(), { timeStyle: "short" })}.`}>
        <Button press type="button" size="sm" variant="secondary" onClick={unfinished.resume}>
          Continue
        </Button>
        <Button press type="button" size="sm" variant="ghost" onClick={unfinished.discard}>
          Discard
        </Button>
      </Row>
    </Callout>
  );
}
