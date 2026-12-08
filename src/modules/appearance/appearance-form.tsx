"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useTheme } from "next-themes";
import { Laptop, Moon, Sun, TableProperties, Type, ZoomIn } from "lucide-react";
import { toast } from "@/lib/toast";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { SaveBar } from "@/components/ui/save-bar";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { FormError } from "@/components/form-error";
import { useTableDensity, type TableDensity } from "@/components/use-table-density";
import { upsertUserSettings } from "./actions";

const emptySubscribe = () => () => {};

export function AppearanceForm({ initialFont, initialSize }: { initialFont: string; initialSize: string }) {
  const [isPending, startTransition] = useTransition();
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const { theme, setTheme } = useTheme();
  const { density, setDensity } = useTableDensity();
  const [selectedFont, setSelectedFont] = useState(initialFont);
  const [selectedSize, setSelectedSize] = useState(initialSize);
  const [serverError, setServerError] = useState("");
  const displayTheme = mounted ? (theme ?? "system") : "system";

  const [saved, setSaved] = useState({ font: initialFont, size: initialSize });
  const dirty = selectedFont !== saved.font || selectedSize !== saved.size;
  useUnsavedChanges(dirty);

  const handleSave = () => {
    const font = selectedFont;
    const size = selectedSize;
    setServerError("");

    startTransition(async () => {
      const result = await upsertUserSettings(font, size);
      if (result?.error) {
        setServerError(result.error);
        toast.error(result.error);
      } else {
        setSaved({ font, size });
        toast.success("Appearance settings updated successfully.");
      }
    });
  };

  return (
    <div className="space-y-8 max-w-4xl">
      {/* Live Preview Card */}
      <div className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Live interface preview
        </span>
        <div
          className="mt-3 rounded-md border border-border bg-surface p-4 transition-all"
          style={{
            fontFamily:
              selectedFont === "roboto"
                ? "Roboto, sans-serif"
                : selectedFont === "opensans"
                  ? "'Open Sans', sans-serif"
                  : selectedFont === "lato"
                    ? "Lato, sans-serif"
                    : "Inter, sans-serif",
            fontSize: selectedSize === "small" ? "92%" : selectedSize === "large" ? "110%" : "100%",
          }}
        >
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <p className="font-semibold text-foreground">INV-2026-0042</p>
              <p className="text-xs text-muted-foreground">Acme Industrial Equipment LLC</p>
            </div>
            <span className="rounded bg-success/15 px-2 py-0.5 text-xs font-medium text-success">
              Paid • AED 12,450.00
            </span>
          </div>
          <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
            <span>Font: <strong className="text-foreground capitalize">{selectedFont}</strong></span>
            <span>Scaling: <strong className="text-foreground capitalize">{selectedSize}</strong></span>
            <span>Theme: <strong className="text-foreground capitalize">{displayTheme}</strong></span>
            <span>Density: <strong className="text-foreground capitalize">{density}</strong></span>
          </div>
        </div>
      </div>

      {/* Theme Mode */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Sun className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Color theme</h2>
        </div>
        <ChoiceCardGroup ariaLabel="Color theme" className="sm:grid-cols-3">
          {[
            { id: "light", label: "Light", icon: Sun, desc: "Clean, high-contrast light mode." },
            { id: "dark", label: "Dark", icon: Moon, desc: "Easy on the eyes in low light." },
            { id: "system", label: "System", icon: Laptop, desc: "Follows your operating system." },
          ].map((item) => (
            <ChoiceCard
              key={item.id}
              selected={mounted && theme === item.id}
              onSelect={() => setTheme(item.id)}
              icon={<item.icon />}
              title={item.label}
              description={item.desc}
            />
          ))}
        </ChoiceCardGroup>
      </section>

      {/* Font Family */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <Type className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Font family</h2>
        </div>
        <ChoiceCardGroup ariaLabel="Font family" className="sm:grid-cols-2">
          {[
            { id: "inter", label: "Inter (Default)", description: "The standard system font." },
            { id: "roboto", label: "Roboto", description: "A geometric, mechanical font." },
            { id: "opensans", label: "Open Sans", description: "Friendly and highly readable." },
            { id: "lato", label: "Lato", description: "Warm and balanced proportions." },
          ].map((font) => (
            <ChoiceCard
              key={font.id}
              selected={selectedFont === font.id}
              onSelect={() => setSelectedFont(font.id)}
              title={font.label}
              description={font.description}
            />
          ))}
        </ChoiceCardGroup>
      </section>

      {/* Text Scaling */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <ZoomIn className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Text scaling</h2>
        </div>
        <ChoiceCardGroup ariaLabel="Text scaling" className="sm:grid-cols-3">
          {[
            { id: "small", label: "Small (92%)", desc: "More data on screen." },
            { id: "normal", label: "Normal (Default)", desc: "Standard text size." },
            { id: "large", label: "Large (110%)", desc: "Easier reading." },
          ].map((size) => (
            <ChoiceCard
              key={size.id}
              selected={selectedSize === size.id}
              onSelect={() => setSelectedSize(size.id)}
              title={size.label}
              description={size.desc}
            />
          ))}
        </ChoiceCardGroup>
      </section>

      {/* Table & Interface Density */}
      <section className="rounded-lg border border-border bg-surface-raised p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-2 border-b border-border pb-3">
          <TableProperties className="size-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">Table & grid density</h2>
        </div>
        <ChoiceCardGroup ariaLabel="Table density" className="sm:grid-cols-3">
          {[
            { id: "compact" as TableDensity, label: "Compact", desc: "Tight row heights for maximum information per screen." },
            { id: "default" as TableDensity, label: "Default", desc: "Balanced row padding and readable row heights." },
            { id: "comfortable" as TableDensity, label: "Comfortable", desc: "Spacious layout with generous touch padding." },
          ].map((item) => (
            <ChoiceCard
              key={item.id}
              selected={density === item.id}
              onSelect={() => setDensity(item.id)}
              title={item.label}
              description={item.desc}
            />
          ))}
        </ChoiceCardGroup>
      </section>

      {serverError && <FormError message={serverError} />}

      <SaveBar
        dirty={dirty}
        saving={isPending}
        onSave={handleSave}
        onDiscard={() => {
          setSelectedFont(saved.font);
          setSelectedSize(saved.size);
        }}
      />
    </div>
  );
}
