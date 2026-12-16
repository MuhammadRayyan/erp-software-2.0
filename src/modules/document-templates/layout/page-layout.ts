import { printedPage } from "./parts";
import type { LayoutData } from "./layout-html";
import type { TemplateSettings } from "../template-settings";

/** The plain blocks a template prints (parts expanded, hidden items left out); null for custom HTML and receipts' standard layout. */
export function pageLayoutOf(settings: TemplateSettings): LayoutData | null {
  if (settings.templateType !== "layout" && settings.templateType !== "designer") return null;
  return printedPage(settings);
}
