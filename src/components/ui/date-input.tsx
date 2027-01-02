"use client";

import * as React from "react";
import { CalendarDays } from "lucide-react";
import { cn } from "@/lib/cn";
import { dateText, finishedDateText, parseDateText } from "@/lib/date-text";
import { watchSaves } from "@/lib/wrong-date";
import { textControl } from "./control-styles";

/** Only fetched when a calendar is opened. */
const DateCalendar = React.lazy(() => import("./date-calendar"));

const NOT_A_DATE = "This is not a date. Type it like 29/12/2026.";

function outOfRange(iso: string, min?: string, max?: string) {
  if (!iso || !((min && iso < min) || (max && iso > max))) return "";
  return `Choose a date ${[min && `from ${dateText(min)}`, max && `up to ${dateText(max)}`].filter(Boolean).join(" ")}.`;
}

/** What the form library and change handlers get as "the input": its value is always 2026-12-29 or empty. */
type DateHandle = Pick<HTMLInputElement, "value" | "type" | "focus" | "blur" | "select"> & Readonly<Pick<HTMLInputElement, "name" | "id">>;

/**
 * The one date field, given by `<Input type="date">`. It shows "29 Dec 2026"
 * whatever the browser's language, reads what people type day first (see
 * `parseDateText`), and hands on the ISO date: `value`, `defaultValue`,
 * `onChange` and a form's `register` work as on the browser's own. What is no
 * date stays in the field with a message under it: the field keeps its last
 * date (so a list or report keeps its range), and nothing near it is saved
 * until it is put right (`watchSaves`).
 */
export function DateInput({
  className,
  value,
  defaultValue,
  min,
  max,
  name,
  id,
  ref,
  onChange,
  onBlur,
  onClick,
  onKeyDown,
  ...props
}: Omit<React.ComponentProps<"input">, "type">) {
  const input = React.useRef<HTMLInputElement>(null);
  const box = React.useRef<HTMLDivElement>(null);
  const fallbackId = React.useId();
  const [own, setOwn] = React.useState(String(defaultValue ?? ""));
  // What is being typed, until it is read; afterwards only what is no date.
  const [typed, setTyped] = React.useState<string | null>(null);
  // The date the field kept when what was typed was none.
  const [refused, setRefused] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<false | "typing" | "calendar">(false);
  const iso = value === undefined ? own : String(value ?? "");
  // A date set from outside replaces what was no date.
  const wrong = typed !== null && refused === iso;
  const text = typed !== null && (wrong || refused === null) ? typed : dateText(iso);
  const problem = wrong ? NOT_A_DATE : outOfRange(iso, min as string | undefined, max as string | undefined);
  const editable = !props.disabled && !props.readOnly;
  const messageId = `${id ?? fallbackId}-date-problem`;
  // The form says it itself under the field.
  const showProblem = wrong || (Boolean(problem) && !props["aria-invalid"]);

  const latest = React.useRef({ iso, name: name ?? "", id: id ?? "" });
  React.useLayoutEffect(() => {
    latest.current = { iso, name: name ?? "", id: id ?? "" };
    // What a save looks at.
    input.current?.setCustomValidity(problem);
  });
  React.useEffect(watchSaves, []);

  const [handle] = React.useState<DateHandle>(() => ({
    type: "date",
    get name() { return latest.current.name; },
    get id() { return latest.current.id; },
    get value() { return latest.current.iso; },
    set value(next: string) {
      latest.current.iso = String(next ?? "");
      setOwn(latest.current.iso);
      setTyped(null);
      setRefused(null);
    },
    focus: (options) => input.current?.focus(options),
    blur: () => input.current?.blur(),
    select: () => input.current?.select(),
  }));
  React.useImperativeHandle(ref as React.Ref<DateHandle>, () => handle);

  function change(next: string) {
    if (next === latest.current.iso) return;
    latest.current.iso = next;
    setOwn(next);
    onChange?.({ type: "change", target: handle, currentTarget: handle, preventDefault() {}, stopPropagation() {} } as unknown as React.ChangeEvent<HTMLInputElement>);
  }

  /** Reads what stands in the field, on leaving it or pressing Enter. */
  function read() {
    if (typed === null || wrong) return;
    const next = typed.trim() === "" ? "" : parseDateText(typed);
    if (next === null) {
      setRefused(latest.current.iso);
      // At once, for a save on the same key press or click.
      input.current?.setCustomValidity(NOT_A_DATE);
      return;
    }
    setTyped(null);
    change(next);
  }

  function choose(next: string) {
    setTyped(null);
    setRefused(null);
    setOpen(false);
    change(next);
    input.current?.focus();
  }

  return (
    <>
      <div ref={box} className={cn("relative block h-9 w-full text-sm", className)}>
        <input
          {...props}
          ref={input}
          id={id}
          type="text"
          data-date=""
          aria-keyshortcuts="ArrowDown"
          aria-invalid={props["aria-invalid"] ?? (problem ? true : undefined)}
          aria-describedby={cn(props["aria-describedby"], showProblem && messageId) || undefined}
          autoComplete="off"
          spellCheck={false}
          className={cn("block size-full pl-3 pr-8 read-only:bg-surface-muted", textControl)}
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            setTyped(next);
            setRefused(null);
            setOpen(false);
            const finished = next.trim() === "" ? "" : finishedDateText(next);
            if (finished !== null) change(finished);
          }}
          onBlur={(event) => {
            read();
            onBlur?.({ ...event, type: "blur", target: handle, currentTarget: handle } as unknown as React.FocusEvent<HTMLInputElement>);
          }}
          onClick={(event) => {
            onClick?.(event);
            if (editable) setOpen((current) => current || "typing");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") read();
            onKeyDown?.(event);
            if (event.key === "ArrowDown" && !event.defaultPrevented && editable) {
              event.preventDefault();
              read();
              setOpen("calendar");
            }
          }}
        />
        {/* Out of the tab order: the arrow down in the field opens the same calendar. */}
        <button
          type="button"
          tabIndex={-1}
          aria-label="Open the calendar"
          aria-haspopup="dialog"
          aria-expanded={Boolean(open)}
          aria-controls={open ? `${messageId}-calendar` : undefined}
          disabled={!editable}
          className="no-print absolute inset-y-0 right-0 flex w-8 items-center justify-center rounded-[6px] text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          onClick={() => setOpen((current) => (current ? false : "calendar"))}
        >
          <CalendarDays className="size-4" aria-hidden />
        </button>
        {name && <input type="hidden" name={name} value={iso} disabled={props.disabled} />}
        {open && (
          <React.Suspense fallback={null}>
            <DateCalendar
              id={`${messageId}-calendar`}
              box={box}
              value={iso}
              min={min as string | undefined}
              max={max as string | undefined}
              takeFocus={open === "calendar"}
              onChoose={choose}
              onClose={(back) => {
                setOpen(false);
                if (back) input.current?.focus();
              }}
            />
          </React.Suspense>
        )}
      </div>
      {showProblem && <p id={messageId} className="field-error" role="alert">{problem}</p>}
    </>
  );
}
