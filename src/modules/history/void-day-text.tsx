"use client";

import { useEffect, useRef, useState } from "react";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { actionErrorMessage } from "@/lib/action-result";
import { getVoidDayAction } from "./actions";
import type { VoidDayType, VoidDayView } from "./void-day-types";

/** What a window that voids or deletes something shows of the day, and the day it is to be: read `dayRef.current` when it is confirmed. */
export type ChosenDay = { current: string | undefined };

/**
 * In the window that voids or deletes something posted: what happens, and the
 * day it leaves the books. Mount it when the window opens. Something deleted on
 * its own day is simply gone, so there the day isn't shown.
 */
export function VoidDayText({ businessId, type, id, text, dayRef, cameBack = false, deletes = false }: { businessId: string; type: VoidDayType; id: string; text?: string; dayRef: ChosenDay; cameBack?: boolean; deletes?: boolean }) {
  const [view, setView] = useState<VoidDayView | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const chosen = useRef(dayRef);

  useEffect(() => {
    let current = true;
    const target = chosen.current;
    target.current = undefined;
    getVoidDayAction(businessId, type, id, cameBack)
      .catch((cause) => ({ day: undefined, error: actionErrorMessage(cause, "This could not be checked. Try again.") }))
      .then((result) => {
        if (!current) return;
        if (result.error) return setError(result.error);
        if (!result.day) return;
        setView(result.day);
        setValue(result.day.day);
        target.current = result.day.day;
      });
    return () => { current = false; target.current = undefined; };
  }, [businessId, type, id, cameBack]);

  return (
    <div className="space-y-4">
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : (view?.why ?? text) && <p className="text-sm text-muted-foreground">{view?.why ?? text}</p>}
      {view && !(deletes && view.own) && (
        <FormField label={cameBack ? "Came back on" : "Day"} htmlFor="void-day" required className={FIELD_WIDTH.sm}>
          <Input id="void-day" type="date" min={view.earliest} max={view.latest} value={value} onChange={(event) => { setValue(event.target.value); dayRef.current = event.target.value; }} />
        </FormField>
      )}
    </div>
  );
}
