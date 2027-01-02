"use client";

import { useCallback, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { formatDate } from "@/core/format";
import { andList } from "@/lib/and-list";
import type { EditAnswers, EditQuestion } from "@/modules/documents/edit-question";

/**
 * The one question of a save (documents/edit-question.ts): `while (result.question)
 * { answers = await ask(result.question); … }`. Null: the person went back to
 * the form, nothing is saved. Render `dialog` once.
 */
export function useEditQuestion(): { ask: (question: EditQuestion) => Promise<EditAnswers | null>; dialog: ReactNode } {
  const [asked, setAsked] = useState<{ question: EditQuestion; answer: (answers: EditAnswers | null) => void } | null>(null);
  const ask = useCallback((question: EditQuestion) => new Promise<EditAnswers | null>((resolve) => {
    setAsked({ question, answer: (answers) => { setAsked(null); resolve(answers); } });
  }), []);
  return { ask, dialog: asked && <EditQuestionDialog {...asked} /> };
}

function EditQuestionDialog({ question: { emailed, move, book }, answer }: { question: EditQuestion; answer: (answers: EditAnswers | null) => void }) {
  const [moves, setMoves] = useState(true);
  const numbers = move ? andList(move.numbers) : "";
  const given: EditAnswers = { ...(move ? { move: moves } : {}), ...(book ? { bookOn: book.day } : {}) };
  const onlyMove = Boolean(move && !emailed && !book);
  const title = emailed ? "The customer already has this invoice" : book ? `Book it on ${formatDate(book.day)}?` : `${numbers} paid only this invoice`;

  return (
    <DialogRoot open unsaved={false} onOpenChange={(open) => !open && answer(null)}>
      <DialogContent role="alertdialog" className="max-w-xl">
        <DialogTitle className="pr-6">{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="mt-2 space-y-2">
            {emailed && <p>It was emailed at {emailed.totalText}.</p>}
            {emailed?.noNote && <p>{emailed.noNote}</p>}
            {book && <p>{book.why} The invoice keeps its own date.</p>}
            {book?.advice && <p>{book.advice}</p>}
            {onlyMove && <p>Move {move!.numbers.length > 1 ? "them" : "it"} to {move!.to} too?</p>}
          </div>
        </DialogDescription>
        {move && !onlyMove && <div className="mt-4"><CheckboxField label={`Move ${numbers} to ${move.to} too`} checked={moves} onCheckedChange={(checked) => setMoves(checked === true)} /></div>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {onlyMove ? (
            <>
              <Button type="button" press variant="secondary" onClick={() => answer({ move: false })}>Leave the money</Button>
              <Button type="button" press onClick={() => answer({ move: true })}>Move it too</Button>
            </>
          ) : emailed ? (
            <>
              <Button type="button" press variant={emailed.noNote ? "primary" : "secondary"} onClick={() => answer({ ...given, emailed: "change" })}>Just change it and email it again</Button>
              {!emailed.noNote && <Button type="button" press onClick={() => answer({ ...given, emailed: "credit_note" })}>Correct it with a credit note</Button>}
            </>
          ) : (
            <>
              <Button type="button" press variant="secondary" onClick={() => answer(null)}>Cancel</Button>
              <Button type="button" press onClick={() => answer(given)}>Book it</Button>
            </>
          )}
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
