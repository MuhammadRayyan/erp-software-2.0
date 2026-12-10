import { designToLayout } from "./design";
import { parseLayout, type LayoutData } from "./layout-html";
import type { TemplateSettings } from "../template-settings";

/** The blocks a Blocks (beta) or Designer (beta) template prints; null for the other designs. */
export function pageLayoutOf(settings: Pick<TemplateSettings, "templateType" | "layout" | "design">): LayoutData | null {
  if (settings.templateType === "layout") return parseLayout(settings.layout);
  if (settings.templateType === "designer") return designToLayout(settings.design);
  return null;
}
