import { normalizeTemplateSettings, printedPage } from "./parts";
import type { LayoutData } from "./layout-html";
import type { TemplateSettings } from "../template-settings";

/** The plain blocks a template prints (parts expanded, hidden items left out); null for custom HTML. */
export function pageLayoutOf(settings: TemplateSettings): LayoutData | null {
  if (settings.templateType !== "layout" && settings.templateType !== "designer") return null;
  return printedPage(settings);
}

/** The settings where a page has to be drawn: a custom HTML template's look on the default page, any other as it is. */
export const onPage = (settings: TemplateSettings): TemplateSettings =>
  settings.templateType === "custom-html" ? normalizeTemplateSettings({ ...settings, templateType: "layout", layout: null }) : settings;
