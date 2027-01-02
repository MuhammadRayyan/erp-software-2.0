"use client";

import { useCallback, useState, type ReactNode } from "react";
import { ConfirmDialog, type ConfirmDialogRequest } from "@/components/ui/confirm-dialog";

type Question = Omit<ConfirmDialogRequest, "onConfirm" | "record">;

/**
 * A question in the middle of a save: `if (!await confirmed({ … })) return;`.
 * The form stays busy until it is answered. Render `question` once.
 */
export function useQuestion(): { confirmed: (question: Question) => Promise<boolean>; question: ReactNode } {
  const [asked, setAsked] = useState<{ question: Question; answer: (yes: boolean) => void } | null>(null);
  const confirmed = useCallback((question: Question) => new Promise<boolean>((resolve) => {
    setAsked({ question, answer: (yes) => { setAsked(null); resolve(yes); } });
  }), []);
  return {
    confirmed,
    question: asked && <ConfirmDialog open {...asked.question} onOpenChange={(open) => !open && asked.answer(false)} onConfirm={() => asked.answer(true)} />,
  };
}
