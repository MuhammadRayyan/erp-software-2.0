"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useForm, type FieldValues, type Path, type UseFormProps, type UseFormReturn } from "react-hook-form";
import { useUnfinished, type Unfinished } from "@/hooks/use-unfinished";
import { actionErrorMessage, isRedirectError } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { wrongDateInTheWay } from "@/lib/wrong-date";
import { withoutEmptyLines } from "@/modules/documents/empty-lines";

/** What a form holds outside react-hook-form (custom fields, template choice): kept and put back with it. */
export type TypedBeside = { dirty: boolean; values: Record<string, unknown>; restore: (values: Record<string, unknown>) => void };

const BESIDE = "beside:";

/**
 * react-hook-form's `useForm` for a form that saves a record: one save at a time, and none after one
 * succeeded. A save answers before the next page is there, so the form stays busy
 * (`formState.isSubmitting`) until it is left; a double click would otherwise save a second record.
 * A refused or failed save makes the form usable again.
 *
 * What was typed is never lost: it is kept in this tab until it is saved
 * (`useUnfinished`); show `<UnfinishedBanner unfinished={form.unfinished} />`
 * above the form. `beside`: what the form holds outside react-hook-form.
 * `keep: false`: a form in a window, which only asks before it is left.
 *
 * Saved means the action redirected. A submit handler that moves on by itself (`router.push`, closing
 * its dialog) returns `true` instead. A page that opens the same form empty after a save gives it a new
 * `key`, as the `fresh` parameter of the "new" pages does.
 */
export function useSaveForm<TFieldValues extends FieldValues = FieldValues, TContext = any, TTransformedValues = TFieldValues>(
  props?: UseFormProps<TFieldValues, TContext, TTransformedValues>,
  { beside, keep = true }: { beside?: TypedBeside; keep?: boolean } = {},
): UseFormReturn<TFieldValues, TContext, TTransformedValues> & { unfinished: Unfinished; beside?: TypedBeside } {
  const form = useForm<TFieldValues, TContext, TTransformedValues>({
    // By the order of the page, not of registration: `focusFirstInvalidField` does it.
    shouldFocusError: false,
    ...props,
  });
  const { handleSubmit: submitForm, formState: ownState } = form;
  // The ref stops a click that comes before the busy button is drawn.
  const locked = useRef(false);
  const [saved, setSaved] = useState(false);
  const { getValues, reset, setValue } = form;
  const unfinished = useUnfinished({
    keep,
    dirty: (ownState.isDirty || Boolean(beside?.dirty)) && !saved,
    values: () => ({ ...getValues(), ...Object.fromEntries(Object.entries(beside?.values ?? {}).map(([key, value]) => [BESIDE + key, value])) }) as Record<string, unknown>,
    restore: (values) => {
      const entries = Object.entries(values);
      reset(Object.fromEntries(entries.filter(([key]) => !key.startsWith(BESIDE))) as TFieldValues, { keepDefaultValues: true });
      beside?.restore(Object.fromEntries(entries.filter(([key]) => key.startsWith(BESIDE)).map(([key, value]) => [key.slice(BESIDE.length), value])));
    },
  });
  const { forget } = unfinished;

  const handleSubmit = useCallback<typeof submitForm>(
    (onValid, onInvalid) => async (event) => {
      event?.preventDefault?.();
      if (locked.current || wrongDateInTheWay()) return;
      locked.current = true;
      let done = false;
      try {
        await submitForm(async (values, submitEvent) => {
          try {
            // The empty lines the document drops leave the form too, so that what the server says about a line lands on it.
            const typed = getValues("lines" as Path<TFieldValues>) as unknown;
            const sent = (values as { lines?: unknown }).lines;
            if (Array.isArray(typed) && Array.isArray(sent) && sent.length < typed.length && withoutEmptyLines(typed).length === sent.length) {
              setValue("lines" as Path<TFieldValues>, withoutEmptyLines(typed) as never);
            }
            done = (await onValid(values, submitEvent)) === true;
          } catch (error) {
            done = isRedirectError(error);
            if (done) throw error;
            // Never silent: the handler had no answer for this itself.
            toast.error(actionErrorMessage(error, "This could not be saved. What you typed is still here."));
          } finally {
            // Before react-hook-form ends its own busy state, so the button never flickers back.
            if (done) {
              setSaved(true);
              forget();
            }
          }
        }, onInvalid)(event);
      } finally {
        if (!done) locked.current = false;
      }
    },
    [submitForm, forget, getValues, setValue],
  );

  const formState = useMemo<typeof ownState>(
    // The other fields stay react-hook-form's own getters: reading one is what subscribes to it.
    () => Object.create(ownState, {
      isSubmitting: { get: () => ownState.isSubmitting || saved },
      // react-hook-form also calls a refused save successful when the refusal is shown above the form.
      isSubmitSuccessful: { get: () => saved },
    }),
    [ownState, saved],
  );

  return { ...form, handleSubmit, formState, unfinished, beside };
}
