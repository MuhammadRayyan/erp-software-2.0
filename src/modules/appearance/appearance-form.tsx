"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { FormError } from "@/components/form-error";
import { StatusBadge } from "@/components/status-badge";
import { SaveBar } from "@/components/ui/save-bar";
import { Section, SectionStack } from "@/components/ui/section";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useTableDensity } from "@/components/use-table-density";
import { applyColours } from "@/core/theme/colours";
import { useAccountTheme } from "@/core/theme/use-account-theme";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { cn } from "@/lib/cn";
import { toast } from "@/lib/toast";
import { saveAppearanceSettings, type AppearancePatch } from "./actions";
import {
  ROW_HEIGHT_OPTIONS,
  pickAccent,
  pickNavStyle,
  type AppearanceSettings,
  type NavStyle,
  type ThemeAccent,
  type ThemeFont,
  type ThemeMode,
  type ThemeSize,
} from "./appearance-options";

const emptySubscribe = () => () => {};

/** Each style's light colours, as in globals.css, for its little picture. */
const COLOUR_STYLES: { id: ThemeAccent; name: string; page: string; line: string; tint: string; accent: string; nav: string }[] = [
  { id: "classic", name: "Classic", page: "#f2f5f8", line: "#cbd4df", tint: "#e9f0fb", accent: "#356fd0", nav: "#17294b" },
  { id: "paper", name: "Paper", page: "#f6f6f4", line: "#d3d3cd", tint: "#e9edf6", accent: "#27478f", nav: "#20242c" },
  { id: "gulf", name: "Gulf", page: "#f3f7f7", line: "#c5d1d1", tint: "#e0efee", accent: "#0b6163", nav: "#0f2c2f" },
  { id: "palm", name: "Palm", page: "#f4f7f3", line: "#c9d4c7", tint: "#e4f0e4", accent: "#2c6a35", nav: "#162a1c" },
  { id: "plum", name: "Plum", page: "#f7f5f6", line: "#d3cacf", tint: "#f4e6ee", accent: "#7a3560", nav: "#2c1626" },
  { id: "graphite", name: "Graphite", page: "#f4f5f6", line: "#cbd1d4", tint: "#e6eaec", accent: "#39434a", nav: "#1f262a" },
];

const FONTS: { value: ThemeFont; label: string; family: string }[] = [
  { value: "inter", label: "Inter", family: "var(--font-inter), sans-serif" },
  { value: "roboto", label: "Roboto", family: "Roboto, sans-serif" },
  { value: "opensans", label: "Open Sans", family: "'Open Sans', sans-serif" },
  { value: "lato", label: "Lato", family: "Lato, sans-serif" },
];

const SIZES: { value: ThemeSize; label: string; scale: number }[] = [
  { value: "small", label: "Small", scale: 0.92 },
  { value: "normal", label: "Normal", scale: 1 },
  { value: "large", label: "Large", scale: 1.1 },
];
const scaleOf = (size: ThemeSize) => SIZES.find((option) => option.value === size)?.scale ?? 1;

type ColourChoice = Pick<AppearancePatch, "themeAccent" | "navStyle">;
let latestColours: ColourChoice = {};

/** Shows a colour or sidebar style at once and saves it to the login. */
function chooseColours(choice: ColourChoice) {
  latestColours = { ...latestColours, ...choice };
  applyColours(choice);
  saveAppearanceSettings(choice).then(
    (result) => {
      if (result.error) toast.error(result.error);
      // An answer to an earlier save may have drawn the page in the colours before this one.
      else applyColours(latestColours);
    },
    () => toast.error("Could not save this choice. Check your connection and try again."),
  );
}

/** A small picture of the app in a style's colours: sidebar, heading, button, a list. */
function StylePicture({ colours, navStyle }: { colours: (typeof COLOUR_STYLES)[number]; navStyle: NavStyle }) {
  const coloured = navStyle === "colour";
  return (
    <span aria-hidden="true" className="flex h-[74px] w-full overflow-hidden rounded-[6px]" style={{ background: colours.page }}>
      <span className="flex w-8 flex-col gap-1.5 p-1.5" style={{ background: coloured ? colours.nav : "#ffffff", boxShadow: `inset -1px 0 0 ${colours.line}` }}>
        <span className="h-1 w-4 rounded-full" style={{ background: coloured ? "#ffffff99" : colours.line }} />
        <span className="-mx-0.5 flex h-2.5 items-center rounded-[2px] px-0.5" style={{ background: coloured ? "#ffffff2e" : colours.tint }}>
          <span className="h-1 w-3.5 rounded-full" style={{ background: coloured ? "#ffffff" : colours.accent }} />
        </span>
        <span className="h-1 w-3 rounded-full" style={{ background: coloured ? "#ffffff99" : colours.line }} />
        <span className="h-1 w-4 rounded-full" style={{ background: coloured ? "#ffffff99" : colours.line }} />
      </span>
      <span className="flex flex-1 flex-col gap-1.5 p-2">
        <span className="flex items-center justify-between">
          <span className="h-1.5 w-8 rounded-full bg-[#2b3138]" />
          <span className="h-2.5 w-5 rounded-[2px]" style={{ background: colours.accent }} />
        </span>
        <span className="flex flex-1 flex-col justify-center gap-1.5 rounded-[3px] bg-white px-1.5" style={{ boxShadow: `0 0 0 1px ${colours.line}` }}>
          {[0, 1, 2].map((row) => (
            <span key={row} className="flex justify-between">
              <span className="h-1 rounded-full" style={{ background: colours.accent, width: 14 + row * 3 }} />
              <span className="h-1 w-4 rounded-full" style={{ background: colours.line }} />
            </span>
          ))}
        </span>
      </span>
    </span>
  );
}

/**
 * How the app looks for this person. Colours, sidebar, light or dark and row
 * height apply on the click; typeface and text size show in the sample line
 * first and apply with Save, because they move everything on the page.
 */
export function AppearanceForm({ initial }: { initial: AppearanceSettings }) {
  const [isPending, startTransition] = useTransition();
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const { theme, setTheme } = useAccountTheme();
  const { density, setDensity } = useTableDensity();
  const [accent, setAccent] = useState<ThemeAccent | null>(null);
  const [nav, setNav] = useState<NavStyle | null>(null);
  // The page may be a kept copy from before the last choice: what shows on <html> is right.
  const shownAccent = accent ?? (mounted ? pickAccent(document.documentElement.dataset.accent) : initial.themeAccent);
  const shownNav = nav ?? (mounted ? pickNavStyle(document.documentElement.dataset.nav) : initial.navStyle);

  const [font, setFont] = useState<ThemeFont>(initial.themeFont);
  const [size, setSize] = useState<ThemeSize>(initial.themeSize);
  const [saved, setSaved] = useState({ font, size });
  const [serverError, setServerError] = useState("");
  const dirty = font !== saved.font || size !== saved.size;
  useUnsavedChanges(dirty);

  const handleSave = () => {
    setServerError("");
    startTransition(async () => {
      const result = await saveAppearanceSettings({ themeFont: font, themeSize: size });
      if (result?.error) {
        setServerError(result.error);
        toast.error(result.error);
      } else {
        setSaved({ font, size });
        toast.success("Appearance saved");
      }
    });
  };

  const chooseAccent = (next: ThemeAccent) => {
    setAccent(next);
    chooseColours({ themeAccent: next });
  };
  // Arrow keys move between the styles and choose them, like the other choices here.
  const onStyleKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = COLOUR_STYLES.findIndex((option) => option.id === shownAccent);
    const next = (at + step + COLOUR_STYLES.length) % COLOUR_STYLES.length;
    chooseAccent(COLOUR_STYLES[next].id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };

  return (
    <SectionStack>
      <Section title="Colours">
        <div role="radiogroup" aria-label="Colours" className="grid max-w-[760px] grid-cols-2 gap-4 sm:grid-cols-3" onKeyDown={onStyleKey}>
          {COLOUR_STYLES.map((option) => {
            const selected = shownAccent === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => chooseAccent(option.id)}
                className="group/style cursor-pointer rounded-[8px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                <span className={cn("block overflow-hidden rounded-[7px] transition-shadow", selected ? "shadow-[0_0_0_2px_var(--primary)]" : "shadow-[0_0_0_1px_var(--border-strong)] group-hover/style:shadow-[0_0_0_1px_var(--muted-foreground)]")}>
                  <StylePicture colours={option} navStyle={shownNav} />
                </span>
                <span className={cn("mt-1.5 block text-[13px]", selected ? "font-semibold text-foreground" : "text-muted-foreground")}>{option.name}</span>
              </button>
            );
          })}
        </div>
      </Section>
      <Section title="Sidebar">
        <SegmentedControl
          ariaLabel="Sidebar"
          size="md"
          value={shownNav}
          onValueChange={(value) => {
            setNav(value);
            chooseColours({ navStyle: value });
          }}
          options={[
            { value: "light", label: "Plain" },
            { value: "colour", label: "Coloured" },
          ]}
        />
      </Section>
      <Section title="Light or dark">
        <SegmentedControl
          ariaLabel="Light or dark"
          size="md"
          value={mounted ? ((theme ?? "system") as ThemeMode) : null}
          onValueChange={setTheme}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
            { value: "system", label: "Same as computer" },
          ]}
        />
      </Section>
      <Section title="Row height">
        <SegmentedControl ariaLabel="Row height" size="md" value={density} onValueChange={setDensity} options={ROW_HEIGHT_OPTIONS} />
      </Section>
      <Section title="Text">
        <div className="flex flex-wrap gap-x-4 gap-y-3">
          <SegmentedControl ariaLabel="Font family" size="md" value={font} onValueChange={setFont} options={FONTS.map(({ value, label, family }) => ({ value, label: <span style={{ fontFamily: family }}>{label}</span> }))} />
          <SegmentedControl ariaLabel="Text size" size="md" value={size} onValueChange={setSize} options={SIZES} />
        </div>
        <div
          aria-label="Sample"
          role="group"
          className="mt-4 flex max-w-lg items-center justify-between gap-4 rounded-[8px] border border-border bg-surface-raised px-4 py-3"
          style={{ fontFamily: FONTS.find((option) => option.value === font)?.family, fontSize: `calc(0.875rem * ${scaleOf(size)} / ${scaleOf(saved.size)})` }}
        >
          <span className="font-medium text-primary">INV-0042</span>
          <span className="min-w-0 flex-1 truncate">Acme Industrial Equipment LLC</span>
          <span className="font-semibold">AED 12,450.00</span>
          <StatusBadge status="paid" />
        </div>
      </Section>
      {serverError && <FormError message={serverError} />}
      <SaveBar
        className="mx-0 mt-0 px-0"
        dirty={dirty}
        saving={isPending}
        onSave={handleSave}
        onDiscard={() => {
          setFont(saved.font);
          setSize(saved.size);
        }}
      />
    </SectionStack>
  );
}
