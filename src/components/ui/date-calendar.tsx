"use client";

import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { addDaysIso, addMonthsIso, isDateOnly } from "@/core/dates";
import { calendarWeeks } from "@/lib/date-text";
import { cn } from "@/lib/cn";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const step = "rounded-md p-1.5 text-muted-foreground hover:bg-surface-muted hover:text-foreground";

/** The calendar of a date field: a month of days, weeks from Monday, moved through with the arrow keys. */
export default function DateCalendar({ id, box, value, min, max, takeFocus, onChoose, onClose }: {
  id: string;
  /** The field it belongs to: it opens under it, and a click there doesn't close it. */
  box: React.RefObject<HTMLDivElement | null>;
  value: string;
  min?: string;
  max?: string;
  /** Off while the field is being typed in. */
  takeFocus: boolean;
  onChoose: (iso: string) => void;
  /** `back`: closed with Escape, so the field gets the focus again. */
  onClose: (back: boolean) => void;
}) {
  const today = getBusinessTodayIso();
  const [day, setDay] = React.useState(isDateOnly(value) ? value : today);
  const chosen = React.useRef<HTMLButtonElement>(null);
  const moved = React.useRef(false);
  const refused = (iso: string) => Boolean((min && iso < min) || (max && iso > max));

  React.useEffect(() => {
    if (moved.current) chosen.current?.focus();
    moved.current = false;
  }, [day]);

  // The arrow down in the field while the calendar already stands open.
  React.useEffect(() => {
    if (takeFocus) chosen.current?.focus();
  }, [takeFocus]);

  function onKeyDown(event: React.KeyboardEvent) {
    const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
    const next = {
      ArrowLeft: () => addDaysIso(day, -1),
      ArrowRight: () => addDaysIso(day, 1),
      ArrowUp: () => addDaysIso(day, -7),
      ArrowDown: () => addDaysIso(day, 7),
      Home: () => addDaysIso(day, -weekday),
      End: () => addDaysIso(day, 6 - weekday),
      PageUp: () => addMonthsIso(day, event.shiftKey ? -12 : -1),
      PageDown: () => addMonthsIso(day, event.shiftKey ? 12 : 1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    moved.current = true;
    setDay(next());
  }

  const inField = (event: { target: EventTarget | null }) => box.current?.contains(event.target as Node);
  const goTo = (label: string, months: number, Icon: typeof ChevronLeft) => (
    <button type="button" aria-label={label} className={step} onClick={() => setDay(addMonthsIso(day, months))}>
      <Icon className="size-4" aria-hidden />
    </button>
  );

  return (
    <Popover open onOpenChange={(open) => { if (!open) onClose(false); }}>
      <PopoverAnchor virtualRef={box as React.RefObject<HTMLDivElement>} />
      <PopoverContent
        id={id}
        align="start"
        aria-label="Choose a date"
        className="w-68 p-3"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (takeFocus) chosen.current?.focus();
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={() => onClose(true)}
        onInteractOutside={(event) => { if (inField(event)) event.preventDefault(); }}
      >
        <div className="flex items-center justify-between">
          <span className="flex">
            {goTo("Year before", -12, ChevronsLeft)}
            {goTo("Month before", -1, ChevronLeft)}
          </span>
          <span className="text-sm font-semibold" aria-live="polite">{formatDate(day, { month: "long", year: "numeric" })}</span>
          <span className="flex">
            {goTo("Month after", 1, ChevronRight)}
            {goTo("Year after", 12, ChevronsRight)}
          </span>
        </div>
        <table role="grid" aria-label={formatDate(day, { month: "long", year: "numeric" })} className="mt-2 w-full table-fixed text-center text-sm" onKeyDown={onKeyDown}>
          <thead>
            <tr>{WEEKDAYS.map((name) => <th key={name} abbr={name} scope="col" className="pb-1 text-xs font-normal text-muted-foreground">{name.slice(0, 2)}</th>)}</tr>
          </thead>
          <tbody>
            {calendarWeeks(day).map((week) => (
              <tr key={week[0]}>
                {week.map((iso) => (
                  <td key={iso} role="gridcell" aria-selected={iso === value} className="p-px">
                    <button
                      ref={iso === day ? chosen : undefined}
                      type="button"
                      tabIndex={iso === day ? 0 : -1}
                      aria-label={formatDate(iso, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                      aria-current={iso === today ? "date" : undefined}
                      aria-disabled={refused(iso) || undefined}
                      className={cn(
                        "tabular h-8 w-full rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        iso.slice(0, 7) !== day.slice(0, 7) && "text-muted-foreground",
                        iso === today && "font-semibold text-primary",
                        iso === value ? "bg-primary font-medium text-primary-foreground" : "hover:bg-surface-muted",
                        refused(iso) && "cursor-not-allowed opacity-40",
                      )}
                      onClick={() => { if (!refused(iso)) onChoose(iso); }}
                    >
                      {Number(iso.slice(8))}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!refused(today) && (
          <button type="button" className="mt-2 w-full rounded-md border-t border-border px-2 py-1.5 text-sm hover:bg-surface-muted" onClick={() => onChoose(today)}>Today</button>
        )}
      </PopoverContent>
    </Popover>
  );
}
