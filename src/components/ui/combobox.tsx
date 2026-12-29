"use client";

import * as React from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/cn";
import { controlDisabled, controlFocusVisible, controlInvalidVisible, controlSurface } from "./control-styles";

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
  keywords?: string[];
  disabled?: boolean;
  /** Listed only once something is typed. */
  onlyWhenTyped?: boolean;
  /** Consecutive options with the same group render under that heading (non-virtualized lists only). */
  group?: string;
}

const VIRTUALIZATION_THRESHOLD = 40;
/** Select: fixed lists longer than this get a search box. */
export const COMBOBOX_SEARCH_THRESHOLD = 10;
const ESTIMATED_OPTION_HEIGHT = 36;

interface ComboboxCreateAction {
  label: string;
  /** Show the action only once something is typed in the search box. */
  requiresQuery?: boolean;
  onTrigger: (searchQuery: string) => void;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  id?: string;
  name?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  /** Said while there is nothing to choose from at all, with the way to the first one (`NoneYet`). */
  noneYet?: React.ReactNode;
  clearLabel?: string;
  allowClear?: boolean;
  searchable?: boolean;
  createAction?: ComboboxCreateAction;
  disabled?: boolean;
  size?: "sm" | "default";
  /** Let a long selected label wrap onto more lines instead of being cut off (line grids). */
  wrapLabel?: boolean;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  /** Id of the element describing this field (e.g. its error message). */
  ariaDescribedBy?: string;
  /** Receives the trigger button (lets react-hook-form focus the field on error). */
  ref?: React.Ref<HTMLButtonElement>;
  className?: string;
  contentClassName?: string;
  align?: "start" | "center" | "end";
  dataGridRow?: number;
  dataGridColId?: string;
  onGridTabAdvance?: (row: number, colId: string, shiftKey: boolean) => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void;
}

function isVisibleEnabledElement(el: HTMLElement) {
  const disabled = el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
  return !disabled && el.offsetParent !== null;
}

function findEnabledRowCells(root: ParentNode, row: number) {
  return Array.from(
    root.querySelectorAll<HTMLElement>(`[data-grid-row="${row}"][data-grid-col-id]`),
  ).filter(isVisibleEnabledElement);
}

function focusGridCell(el: HTMLElement) {
  el.focus();
  if (el instanceof HTMLInputElement) el.select();
}

function advanceFocusFromGrid(
  trigger: HTMLButtonElement | null,
  row: number,
  colId: string,
  shiftKey: boolean,
) {
  const root: ParentNode = trigger?.closest("table, [role='grid'], form") ?? document;
  const rowCells = findEnabledRowCells(root, row);
  const idx = rowCells.findIndex((el) => el.getAttribute("data-grid-col-id") === colId);
  if (idx === -1) return false;
  if (!shiftKey) {
    if (rowCells[idx + 1]) {
      focusGridCell(rowCells[idx + 1]);
      return true;
    }
    const nextRowCells = findEnabledRowCells(root, row + 1);
    if (nextRowCells[0]) {
      focusGridCell(nextRowCells[0]);
      return true;
    }
    return false;
  }
  if (rowCells[idx - 1]) {
    focusGridCell(rowCells[idx - 1]);
    return true;
  }
  if (row > 0) {
    const prevRowCells = findEnabledRowCells(root, row - 1);
    if (prevRowCells.length > 0) {
      focusGridCell(prevRowCells[prevRowCells.length - 1]);
      return true;
    }
  }
  return false;
}

function focusAdjacentOutsideTrigger(trigger: HTMLButtonElement | null, shiftKey: boolean) {
  if (!trigger) return false;
  const focusables = Array.from(
    document.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => {
    if (el.closest("[data-radix-popper-content-wrapper]")) return false;
    if (el === trigger) return true;
    if (el.tabIndex < 0) return false;
    return isVisibleEnabledElement(el);
  });
  const idx = focusables.indexOf(trigger);
  if (idx === -1) return false;
  const target = shiftKey ? focusables[idx - 1] : focusables[idx + 1];
  if (!target) return false;
  focusGridCell(target);
  return true;
}

/**
 * The options that contain every typed word, best match first: names that begin
 * with what was typed, names with words that begin so, names that contain it,
 * then the rest (description, badge, keywords). Groups stay together.
 */
export function filterComboboxOptions(options: ComboboxOption[], search: string): ComboboxOption[] {
  const q = search.trim().toLowerCase();
  if (!q) return options.filter((opt) => !opt.onlyWhenTyped);
  const tokens = q.split(/\s+/).filter(Boolean);
  const ranks = new Map<ComboboxOption, number>();
  for (const opt of options) {
    const label = opt.label.toLowerCase();
    const haystack = [label, opt.description ?? "", opt.badge ?? "", ...(opt.keywords ?? [])].join(" ").toLowerCase();
    if (!tokens.every((tok) => haystack.includes(tok))) continue;
    const words = label.split(/[^\p{L}\p{N}]+/u);
    ranks.set(opt, label.startsWith(q) ? 0 : tokens.every((tok) => words.some((word) => word.startsWith(tok))) ? 1 : tokens.every((tok) => label.includes(tok)) ? 2 : 3);
  }
  const found = [...ranks.keys()].sort((a, b) => ranks.get(a)! - ranks.get(b)!);
  if (!found.some((opt) => opt.group)) return found;
  const groups = [...new Set(found.map((opt) => opt.group))];
  return found.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
}

/** "Select customer…" is a request, not something to find. */
const PROMPT = /^(select|choose)\b/i;

/**
 * Whether the row that chooses nothing ("No project", "All customers") is shown.
 * While something is typed it stands below what was found, so Enter chooses the
 * best match; typing "no pro" still finds it.
 */
export function showsClearRow(clearLabel: string, search: string) {
  if (!search.trim()) return true;
  return !PROMPT.test(clearLabel) && filterComboboxOptions([{ value: "", label: clearLabel }], search).length > 0;
}

function groupConsecutiveOptions(options: ComboboxOption[]) {
  const runs: { group?: string; options: ComboboxOption[] }[] = [];
  for (const opt of options) {
    const last = runs[runs.length - 1];
    if (last && last.group === opt.group) last.options.push(opt);
    else runs.push({ group: opt.group, options: [opt] });
  }
  return runs;
}

export function Combobox({
  options,
  value,
  onValueChange,
  id,
  name,
  placeholder = "Select option…",
  searchPlaceholder = "Type to search…",
  emptyText = "No matching option.",
  noneYet,
  clearLabel = "Clear selection",
  allowClear = false,
  searchable: searchableProp,
  createAction,
  disabled = false,
  size = "default",
  wrapLabel = false,
  ariaLabel,
  ariaInvalid,
  ariaDescribedBy,
  ref: externalRef,
  className,
  contentClassName,
  align = "start",
  dataGridRow,
  dataGridColId,
  onGridTabAdvance,
  onKeyDown,
}: ComboboxProps) {
  "use no memo";
  // Record pickers (customers, items, documents…) always search, so a name or
  // number can be typed or pasted; Select turns it off for short fixed lists.
  const searchable = searchableProp ?? true;
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const commandRef = React.useRef<HTMLDivElement>(null);
  const createButtonRef = React.useRef<HTMLButtonElement>(null);
  const suppressCloseAutoFocusRef = React.useRef(false);
  const [scrollElement, setScrollElement] = React.useState<HTMLDivElement | null>(null);
  const listboxId = React.useId();

  const selectedOption = React.useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  const shouldVirtualize = options.length > VIRTUALIZATION_THRESHOLD;

  // The app's own search: cmdk's accepts letters scattered over the text ("dewa" finds "Owner's equity wages").
  const filteredOptions = React.useMemo(() => filterComboboxOptions(options, search), [options, search]);

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns imperative scroll helpers; component opts out via "use no memo"
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? filteredOptions.length : 0,
    getScrollElement: () => scrollElement,
    estimateSize: () => ESTIMATED_OPTION_HEIGHT,
    initialRect: { width: 320, height: 250 },
    overscan: 6,
  });

  React.useEffect(() => {
    if (!open) {
      setSearch("");
      return;
    }
    if (shouldVirtualize && scrollElement) {
      virtualizer.scrollToOffset(0);
    }
  }, [open, search, shouldVirtualize, scrollElement, virtualizer]);

  function handleSelect(nextValue: string) {
    onValueChange(nextValue);
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
  }

  function runCreate() {
    const query = search.trim();
    suppressCloseAutoFocusRef.current = true;
    // Before the action: a dialog it opens takes the focus from the field, and gives it back.
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
    createAction?.onTrigger(query);
  }

  /** Something is typed and the list shows nothing for it. */
  const nothingMatches = () =>
    Boolean(search.trim()) && filteredOptions.length === 0 && !contentRef.current?.querySelector("[cmdk-item]");

  function handleTabKey(event: React.KeyboardEvent) {
    if (event.key !== "Tab") return;
    let moved = false;
    if (dataGridRow !== undefined && dataGridColId) {
      if (onGridTabAdvance) {
        onGridTabAdvance(dataGridRow, dataGridColId, event.shiftKey);
        moved = true;
      } else {
        moved = advanceFocusFromGrid(triggerRef.current, dataGridRow, dataGridColId, event.shiftKey);
      }
    }
    if (!moved) {
      moved = focusAdjacentOutsideTrigger(triggerRef.current, event.shiftKey);
    }
    if (moved) {
      suppressCloseAutoFocusRef.current = true;
      event.preventDefault();
    }
    setOpen(false);
  }

  const nothingYet = options.length === 0 && Boolean(noneYet);
  const clearRow = allowClear && !nothingYet && showsClearRow(clearLabel, search) ? (
    <CommandGroup>
      <CommandItem
        value={`__clear__ ${clearLabel}`}
        onSelect={() => handleSelect("")}
        className="text-muted-foreground"
      >
        <div className="flex items-center gap-2">
          <Check
            className={cn(
              "size-3.5 shrink-0 text-primary transition-opacity",
              !value ? "opacity-100" : "opacity-0",
            )}
          />
          <span>{clearLabel}</span>
        </div>
      </CommandItem>
    </CommandGroup>
  ) : null;

  const renderOption = (opt: ComboboxOption) => {
    const isSelected = opt.value === value;

    return (
      <CommandItem
        key={opt.value}
        value={`${opt.label} ${opt.value}`}
        disabled={opt.disabled}
        data-value={opt.value}
        data-option-value={opt.value}
        onSelect={() => handleSelect(opt.value)}
        // One that can't be chosen, but says what to use instead, has to be readable.
        className={cn("w-full", opt.description && "data-[disabled=true]:opacity-100")}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Check
            className={cn(
              "size-3.5 shrink-0 text-primary transition-opacity",
              isSelected ? "opacity-100" : "opacity-0",
            )}
          />
          <div className="min-w-0 flex-1">
            <div className={cn("truncate font-medium", opt.disabled && opt.description && "text-muted-foreground")}>{opt.label}</div>
            {opt.description && (
              <div className={cn("text-[11px] text-muted-foreground", !opt.disabled && "truncate")}>{opt.description}</div>
            )}
          </div>
        </div>
        {opt.badge && (
          <span className="shrink-0 rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {opt.badge}
          </span>
        )}
      </CommandItem>
    );
  };

  return (
    <div className="relative flex w-full min-w-0 items-center">
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (disabled) return;
          if (next) suppressCloseAutoFocusRef.current = false;
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <button
            ref={(node) => {
              triggerRef.current = node;
              if (typeof externalRef === "function") externalRef(node);
              else if (externalRef) (externalRef as React.RefObject<HTMLButtonElement | null>).current = node;
            }}
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-haspopup="listbox"
            aria-label={ariaLabel}
            aria-invalid={ariaInvalid}
            aria-describedby={ariaDescribedBy}
            disabled={disabled}
            data-value={value}
            data-grid-row={dataGridRow}
            data-grid-col-id={dataGridColId}
            onKeyDown={(event) => {
              if (
                !disabled &&
                !open &&
                (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")
              ) {
                event.preventDefault();
                setOpen(true);
                return;
              }
              // Typing on the closed field starts a search with that letter.
              if (!disabled && !open && searchable && event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                setSearch(event.key);
                setOpen(true);
                return;
              }
              onKeyDown?.(event);
            }}
            onPaste={(event) => {
              // Pasting a number or name on the closed field searches for it.
              if (disabled || open || !searchable) return;
              const text = event.clipboardData.getData("text").trim();
              if (!text) return;
              event.preventDefault();
              setSearch(text.split(/\r?\n/)[0].slice(0, 200));
              setOpen(true);
            }}
            className={cn(
              "flex w-full min-w-0 items-center justify-between gap-1.5 text-left hover:border-primary/50",
              controlSurface,
              controlFocusVisible,
              controlInvalidVisible,
              controlDisabled,
              size === "sm" ? "px-2 text-xs" : "px-2.5 text-sm",
              wrapLabel
                ? cn(size === "sm" ? "min-h-8 py-1.5" : "min-h-9 py-2", "h-auto items-start")
                : size === "sm" ? "h-8" : "h-9",
              allowClear && value && !disabled ? "pr-11" : "",
              className,
            )}
          >
            <span className={cn(wrapLabel ? "min-w-0 break-words leading-snug" : "truncate", !selectedOption && "text-muted-foreground")}>
              {selectedOption ? selectedOption.label : placeholder}
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>

        {allowClear && value && !disabled && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={clearLabel}
            title={clearLabel}
            onClick={(event) => {
              event.stopPropagation();
              onValueChange("");
              triggerRef.current?.focus();
            }}
            className="disabled:hidden absolute right-6 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}

        <PopoverContent
          align={align}
          className={cn(
            "w-[max(var(--radix-popover-trigger-width),240px)] max-w-[min(420px,calc(100vw-2rem))]",
            contentClassName,
          )}
          onOpenAutoFocus={(event) => {
            if (!searchable) {
              event.preventDefault();
              commandRef.current?.focus({ preventScroll: true });
            }
          }}
          onEscapeKeyDown={() => {
            triggerRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            if (suppressCloseAutoFocusRef.current) {
              suppressCloseAutoFocusRef.current = false;
              event.preventDefault();
              return;
            }
            const active = document.activeElement;
            if (
              active &&
              active !== document.body &&
              active !== triggerRef.current &&
              !contentRef.current?.contains(active)
            ) {
              event.preventDefault();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && createAction && event.target !== createButtonRef.current && !event.nativeEvent.isComposing && nothingMatches()) {
              event.preventDefault();
              runCreate();
              return;
            }
            // The link to the first record: Enter follows it (the list would swallow the key), Tab goes to it as the browser does.
            const firstOne = nothingYet ? contentRef.current?.querySelector<HTMLAnchorElement>("a[href]") : null;
            if (firstOne && event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              firstOne.click();
              return;
            }
            if (firstOne && event.key === "Tab" && !event.shiftKey && event.target !== firstOne) return;
            if (event.key === "Tab") {
              if (
                !event.shiftKey &&
                search.trim().length > 0 &&
                createButtonRef.current &&
                document.activeElement !== createButtonRef.current
              ) {
                event.preventDefault();
                createButtonRef.current.focus();
                return;
              }
              handleTabKey(event);
            }
          }}
        >
          <div ref={contentRef}>
            <Command ref={commandRef} tabIndex={searchable ? undefined : -1} shouldFilter={false} loop>
            {searchable ? (
              <CommandInput
                placeholder={searchPlaceholder}
                value={search}
                onValueChange={setSearch}
                aria-label={searchPlaceholder}
              />
            ) : null}
            <CommandList
              id={listboxId}
              role="listbox"
              onWheel={(event) => event.stopPropagation()}
              className={shouldVirtualize ? "max-h-none overflow-hidden p-0" : undefined}
            >
              {search.trim() ? null : clearRow}

              {filteredOptions.length === 0 ? (search.trim() && clearRow ? null :
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">{nothingYet ? noneYet : emptyText}</div>
              ) : shouldVirtualize ? (
                  <div
                    ref={setScrollElement}
                    className="max-h-[max(6rem,min(250px,calc(var(--radix-popover-content-available-height,100dvh)-5.5rem)))] overflow-y-auto p-1"
                  >
                    <div
                      style={{
                        height: `${virtualizer.getTotalSize()}px`,
                        width: "100%",
                        position: "relative",
                      }}
                    >
                      {virtualizer.getVirtualItems().map((virtualRow) => {
                        const opt = filteredOptions[virtualRow.index];
                        return (
                          <div
                            key={opt.value}
                            data-index={virtualRow.index}
                            ref={virtualizer.measureElement}
                            style={{
                              position: "absolute",
                              top: 0,
                              left: 0,
                              width: "100%",
                              transform: `translateY(${virtualRow.start}px)`,
                            }}
                          >
                            {renderOption(opt)}
                          </div>
                        );
                      })}
                    </div>
                  </div>
              ) : (
                <>
                  {groupConsecutiveOptions(filteredOptions).map((run, index) => (
                    <CommandGroup key={`${run.group ?? ""}-${index}`} heading={run.group}>
                      {run.options.map(renderOption)}
                    </CommandGroup>
                  ))}
                </>
              )}
              {search.trim() ? clearRow : null}
            </CommandList>
            {createAction && (!createAction.requiresQuery || search.trim()) ? (
              <div className="border-t border-border bg-surface/60 p-1">
                <button
                  ref={createButtonRef}
                  type="button"
                  onClick={runCreate}
                  className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-xs font-medium text-primary transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Plus className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {search.trim()
                      ? `${createAction.label}: "${search.trim()}"`
                      : createAction.label}
                  </span>
                </button>
              </div>
            ) : null}
          </Command>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
