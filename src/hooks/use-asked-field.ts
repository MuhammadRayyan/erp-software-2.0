"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { ASKED_FIELD } from "@/lib/way-back";

/** A link that opens a form for one missing detail names its field (`?field=trn`): the form starts with the cursor there. */
export function useAskedField() {
  const field = useSearchParams().get(ASKED_FIELD);
  useEffect(() => {
    const input = field ? document.getElementById(field) : null;
    if (!input) return;
    input.scrollIntoView({ block: "center" });
    input.focus({ preventScroll: true });
  }, [field]);
}
