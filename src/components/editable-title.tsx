"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/lib/toast";

/**
 * A page title with a small pencil that turns it into a text box: Enter or
 * leaving the box saves, Esc cancels. Pass it as `SettingsShell`'s `titleSlot`.
 */
export function EditableTitle({
  value,
  label,
  onSave,
  canEdit = true,
  maxLength,
  emptyMessage = "Enter a name.",
  successMessage,
}: {
  value: string;
  /** Accessible name of the text box, e.g. "Template name". */
  label: string;
  onSave: (next: string) => Promise<{ error?: string }>;
  canEdit?: boolean;
  maxLength?: number;
  emptyMessage?: string;
  successMessage: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  // The new name until the page's own data catches up after the save.
  const [saved, setSaved] = useState<{ from: string; to: string } | null>(null);
  const shown = saved && saved.from === value ? saved.to : value;
  // Set while saving or closing, so the blur that follows Enter does not save twice.
  const settling = useRef(false);
  // Enter and Esc put the keyboard back on the pencil; clicking away does not.
  const refocus = useRef(false);
  const titleRow = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    titleRow.current?.querySelector("button")?.focus();
  }, [editing]);

  function start() {
    settling.current = false;
    setDraft(shown);
    setEditing(true);
  }

  function close(fromKeyboard = true) {
    settling.current = true;
    refocus.current = fromKeyboard;
    setEditing(false);
  }

  async function save(fromKeyboard = true) {
    const next = draft.replace(/\s+/g, " ").trim();
    if (!next) {
      toast.error(emptyMessage);
      return;
    }
    if (next === shown) {
      close(fromKeyboard);
      return;
    }
    settling.current = true;
    setBusy(true);
    const result = await onSave(next);
    setBusy(false);
    if (result.error) {
      settling.current = false;
      toast.error(result.error);
      return;
    }
    setSaved({ from: value, to: next });
    toast.success(successMessage);
    close(fromKeyboard);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  function onBlur() {
    if (settling.current) return;
    // Leaving the box keeps a real change and quietly drops an empty or unchanged one.
    if (!draft.trim() || draft.replace(/\s+/g, " ").trim() === shown) close(false);
    else void save(false);
  }

  if (editing) {
    return (
      <form onSubmit={submit} className="min-w-0 flex-1 sm:max-w-md">
        <Input
          aria-label={label}
          value={draft}
          maxLength={maxLength}
          autoFocus
          disabled={busy}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          className="h-10 text-xl font-semibold tracking-tight"
        />
      </form>
    );
  }

  return (
    <div ref={titleRow} className="flex min-w-0 items-center gap-1">
      <h1 className="page-title min-w-0 break-words">{shown}</h1>
      {canEdit ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-foreground" aria-label={`Rename ${shown}`} onClick={start}>
              <Pencil className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Rename</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
