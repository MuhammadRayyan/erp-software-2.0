"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useSearchParams } from "next/navigation";
import { FileText, Layers } from "lucide-react";
import { useUiState } from "@/core/theme/ui-state-provider";
import { cn } from "@/lib/cn";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useAccountFeature } from "@/components/permissions-provider";
import { LayoutPaper, PAPER_WIDTH } from "./layout-paper";
import { DocumentTemplatePicker, type DocumentTemplatePickerData } from "./document-template-picker";
import { DocumentFieldsButton, DocumentFieldsPanel, useDocumentFieldOverrides } from "./document-field-overrides";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";
import type { TemplateSettings } from "../template-settings";

/** A module-specific tab next to the paper and ledger views (e.g. the e-invoice). */
export type DocumentViewTab = {
  value: string;
  label: string;
  icon?: ReactNode;
  /** A small coloured dot on the tab when its content needs attention or has a final state. */
  indicator?: "info" | "success" | "warning" | "danger";
  content: ReactNode;
};

const INDICATOR_CLASS: Record<NonNullable<DocumentViewTab["indicator"]>, string> = {
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

/** The query parameter that holds the open tab, so links (and reloads) can open a specific tab. */
const DOCUMENT_TAB_PARAM = "tab";

export interface DocumentViewLayoutProps {
  data: DocumentTemplateData;
  settings: TemplateSettings;
  variant: DocumentTemplateVariant;
  pdfUrl?: string;
  documentNumber?: string;
  children?: React.ReactNode;
  defaultView?: string;
  /** Stands first and is open first: the paper a supplier wrote. */
  leadTab?: DocumentViewTab;
  extraTabs?: DocumentViewTab[];
  /** The document's PDF template choice. */
  templatePicker?: DocumentTemplatePickerData;
}

/** The Fields list sits beside the paper from this width of the document area (the A4 paper with its desk, plus the panel). */
const DOCKED_FIELDS_MIN_WIDTH = 1160;

/** The room inside an element in pixels (null until measured). `key`: a new value when the element is another one. */
function useInnerWidth(ref: RefObject<HTMLElement | null>, key: unknown): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, key]);
  return width;
}

/** "Fit" also makes the page larger where there is room, up to here. */
const LARGEST_FIT = 1.25;

const ZOOM_OPTIONS = [
  { value: "75", label: "75%", title: "Scale to 75%" },
  { value: "fit", label: "Fit", title: "As wide as there is room" },
  { value: "100", label: "100%", title: "100% standard size" },
] as const;

export function DocumentViewLayout({
  data,
  settings,
  variant,
  children,
  leadTab,
  defaultView = leadTab?.value ?? "document",
  extraTabs = [],
  templatePicker,
}: DocumentViewLayoutProps) {
  // The open tab lives in the URL (?tab=…): header badges link straight to a tab and a reload keeps it.
  const searchParams = useSearchParams();
  const requested = searchParams.get(DOCUMENT_TAB_PARAM);
  const tabValues = [...(leadTab ? [leadTab.value] : []), "document", ...(children ? ["operations"] : []), ...extraTabs.map((tab) => tab.value)];
  const activeTab = requested && tabValues.includes(requested) ? requested : defaultView;
  const setActiveTab = (next: string) => {
    const params = new URLSearchParams(window.location.search);
    if (next === defaultView) params.delete(DOCUMENT_TAB_PARAM);
    else params.set(DOCUMENT_TAB_PARAM, next);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  };
  const extraTab = [...(leadTab ? [leadTab] : []), ...extraTabs].find((tab) => tab.value === activeTab);
  const [zoom, setZoom] = useState<"fit" | "75" | "100" | null>(null);
  // Unsaved print-field choices show at once; the next settings from the server replace them.
  const [preview, setPreview] = useState<{ base: TemplateSettings; value: TemplateSettings } | null>(null);
  const shownSettings = preview && preview.base === settings ? preview.value : settings;
  const fieldsModel = useDocumentFieldOverrides(templatePicker, settings, data, variant, (value) => setPreview(value ? { base: settings, value } : null));
  // No Fields button while the platform admin has print fields off for the account; stored choices still print.
  const fields = useAccountFeature("pdf.print_fields") ? fieldsModel : null;
  // The Fields list: a panel beside the paper where there is room, else over the page.
  const area = useRef<HTMLDivElement>(null);
  const areaWidth = useInnerWidth(area, activeTab);
  const wide = areaWidth === null ? null : areaWidth >= DOCKED_FIELDS_MIN_WIDTH;
  const docked = wide === true;
  // The page starts at its real size, or as wide as the screen where that is less (a phone).
  const desk = useRef<HTMLDivElement>(null);
  const room = useInnerWidth(desk, activeTab) ?? PAPER_WIDTH;
  const shownZoom = zoom ?? (room < PAPER_WIDTH ? "fit" : "100");
  const scale = shownZoom === "75" ? 0.75 : shownZoom === "100" ? 1 : Math.min(LARGEST_FIT, room / PAPER_WIDTH);
  // Whether it is open beside the paper is one choice for every document.
  const [panelOpen = false, setPanelOpen] = useUiState("pdfFieldsOpen");
  const showPanel = Boolean(fields) && docked && panelOpen && activeTab === "document";
  // The panel slides open from the second measure on (not when the page first draws).
  const [sliding, setSliding] = useState(false);
  useEffect(() => {
    if (wide === null || sliding) return;
    const frame = requestAnimationFrame(() => setSliding(true));
    return () => cancelAnimationFrame(frame);
  }, [wide, sliding]);

  return (
    <div className="w-full space-y-4">
      {/* View Switcher Bar */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <Tabs
          className="max-w-full"
          value={activeTab}
          onValueChange={setActiveTab}
        >
          <TabsList aria-label="Document view modes">
            {leadTab && (
              <TabsTrigger value={leadTab.value} className="gap-2">
                {leadTab.icon}
                <span>{leadTab.label}</span>
              </TabsTrigger>
            )}
            <TabsTrigger value="document" className="gap-2">
              <FileText className="size-3.5" />
              <span>Document</span>
            </TabsTrigger>
            {children && (
              <TabsTrigger value="operations" className="gap-2">
                <Layers className="size-3.5" />
                <span>Details</span>
              </TabsTrigger>
            )}
            {extraTabs.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value} className="gap-2">
                {tab.icon}
                <span>{tab.label}</span>
                {tab.indicator && <span className={cn("size-1.5 rounded-full", INDICATOR_CLASS[tab.indicator])} aria-hidden />}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {activeTab === "document" && (
          <div className="flex flex-wrap items-center gap-3">
            {templatePicker ? <DocumentTemplatePicker picker={templatePicker} /> : null}
            {fields ? <DocumentFieldsButton model={fields} docked={docked} panelOpen={panelOpen} onPanelOpen={setPanelOpen} /> : null}
            {/* Zoom Controls */}
            <SegmentedControl
              ariaLabel="Zoom"
              value={shownZoom}
              onValueChange={setZoom}
              options={ZOOM_OPTIONS}
            />
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {extraTab ? (
        <div className="no-print space-y-6">{extraTab.content}</div>
      ) : activeTab === "document" ? (
        <div
          ref={area}
          className={cn("grid items-start print:block", sliding && "transition-[grid-template-columns] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]")}
          style={{ gridTemplateColumns: showPanel ? "minmax(0,1fr) 19rem" : "minmax(0,1fr) 0rem" }}
        >
          <div className="min-w-0 space-y-4">
            {/* The desk the page lies on. */}
            <div ref={desk} className="print-document-container w-full overflow-x-auto rounded-2xl border border-border bg-surface-muted/90 p-2 sm:min-h-[600px] sm:p-8">
              <LayoutPaper data={data} settings={shownSettings} variant={variant} scale={scale} />
            </div>
          </div>
          {fields && docked ? (
            <div className="no-print sticky top-18 overflow-hidden" inert={!showPanel}>
              <div className={cn("w-[19rem] pl-4 transition-opacity duration-200", showPanel ? "opacity-100" : "opacity-0")}>
                <DocumentFieldsPanel model={fields} onClose={() => setPanelOpen(false)} />
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        /* Details view */
        <div className="space-y-6">{children}</div>
      )}
    </div>
  );
}
