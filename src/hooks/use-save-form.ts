"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { useForm, type FieldValues, type UseFormProps, type UseFormReturn } from "react-hook-form";
import { isRedirectError } from "@/lib/action-result";

/**
 * react-hook-form's `useForm` for a form that saves a record: one save at a time, and none after one
 * succeeded. A save answers before the next page is there, so the form stays busy
 * (`formState.isSubmitting`) until it is left; a double click would otherwise save a second record.
 * A refused or failed save makes the form usable again.
 *
 * Saved means the action redirected. A submit handler that moves on by itself (`router.push`, closing
 * its dialog) returns `true` instead. A page that opens the same form empty after a save gives it a new
 * `key`, as the `fresh` parameter of the "new" pages does.
 */
export function useSaveForm<TFieldValues extends FieldValues = FieldValues, TContext = any, TTransformedValues = TFieldValues>(
  props?: UseFormProps<TFieldValues, TContext, TTransformedValues>,
): UseFormReturn<TFieldValues, TContext, TTransformedValues> {
  const form = useForm<TFieldValues, TContext, TTransformedValues>({
    // By the order of the page, not of registration: `focusFirstInvalidField` does it.
    shouldFocusError: false,
    ...props,
  });
  const { handleSubmit: submitForm, formState: ownState } = form;
  // The ref stops a click that comes before the busy button is drawn.
  const locked = useRef(false);
  const [saved, setSaved] = useState(false);

  const handleSubmit = useCallback<typeof submitForm>(
    (onValid, onInvalid) => async (event) => {
      event?.preventDefault?.();
      if (locked.current) return;
      locked.current = true;
      let done = false;
      try {
        await submitForm(async (values, submitEvent) => {
          try {
            done = (await onValid(values, submitEvent)) === true;
          } catch (error) {
            done = isRedirectError(error);
            throw error;
          } finally {
            // Before react-hook-form ends its own busy state, so the button never flickers back.
            if (done) setSaved(true);
          }
        }, onInvalid)(event);
      } finally {
        if (!done) locked.current = false;
      }
    },
    [submitForm],
  );

  const formState = useMemo<typeof ownState>(
    // The other fields stay react-hook-form's own getters: reading one is what subscribes to it.
    () => Object.create(ownState, { isSubmitting: { get: () => ownState.isSubmitting || saved } }),
    [ownState, saved],
  );

  return { ...form, handleSubmit, formState };
}
