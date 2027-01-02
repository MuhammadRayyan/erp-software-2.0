import type { ReactNode } from "react";
import { LinkedText } from "@/components/linked-text";
import { Callout } from "@/components/ui/callout";
import type { EditLock, HeldField } from "@/modules/documents/engine/invoice-edit-lock";

/** Why fields of the form are grey and what to do instead: one line above it. */
export function EditLockNotice({ lock }: { lock: Pick<EditLock, "text" | "links"> | null | undefined }) {
  return lock?.text ? <Callout className="mb-5"><LinkedText text={lock.text} links={lock.links} /></Callout> : null;
}

/** Whether one of these groups of fields is held. */
export const holds = (held: readonly HeldField[] | undefined, ...fields: HeldField[]) => Boolean(held?.some((field) => fields.includes(field)));

/** Greys every control in it while `when`; its box takes no place of its own, so the grid around it stays. */
export function Held({ when, children }: { when: boolean; children: ReactNode }) {
  return <fieldset disabled={when} className="contents">{children}</fieldset>;
}
