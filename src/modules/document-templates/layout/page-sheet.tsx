import type { CSSProperties, ReactNode } from "react";
import { pageFrame } from "./layout-html";
import { fontFamilyCss } from "./fonts";
import { documentWatermark } from "../document-watermark";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData } from "../types";

/** The on-screen A4 sheet width (A4 is 595.28 pt = 794 px). */
export const PAGE_WIDTH = 794;
export const PAGE_HEIGHT = 1123;

const imageStyle: CSSProperties = { display: "block", width: "100%", height: "100%", objectFit: "contain" };

/**
 * One A4 sheet as the editors draw it: the letterhead (header and footer
 * images, or a background image), the margins, page numbers and the
 * watermark around the blocks, laid out like the on-screen paper view of
 * renderLayoutDocument so the editor looks like the print. Inline styles
 * only: it is drawn inside a shadow root (Simple) and inside Puck's frame
 * (Advanced), where the app's classes do not apply.
 */
export function PageSheet({ settings, data, children, onClick }: { settings: TemplateSettings; /** The sample document: its status and trial decide the watermark, as in print. */ data?: Pick<DocumentTemplateData, "status" | "trial">; children: ReactNode; onClick?: () => void }) {
  const frame = pageFrame(settings);
  const footerHeight = frame.footer?.heightPt ?? 0;
  // "Text runs over the images": they sit behind the blocks, which start at the margins.
  const behind: CSSProperties = frame.overlap ? { position: "absolute", top: 0, left: 0, right: 0, zIndex: 0 } : {};
  // The same text and type as the printed watermark (renderLayoutDocument, watermarkOverlayHtml).
  const watermark = documentWatermark(data?.status, (settings.watermarkText ?? "").trim(), data?.trial) ?? "";
  const font = fontFamilyCss(settings.fontName);
  return (
    <div
      onClick={onClick}
      style={{
        position: "relative",
        width: PAGE_WIDTH,
        minHeight: PAGE_HEIGHT,
        boxSizing: "border-box",
        background: frame.background ? `#fff url("${frame.background}") center top / 100% ${PAGE_HEIGHT}px repeat-y` : "#fff",
      }}
    >
      {frame.header ? (
        <div style={{ height: `${frame.header.heightPt}pt`, ...behind }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- embedded data URL inside the printed page */}
          <img src={frame.header.src} alt="" style={imageStyle} />
        </div>
      ) : null}
      <div className="l-page" style={{ position: "relative", zIndex: 1, padding: `${frame.top}pt ${frame.right}pt ${frame.bottom + frame.footerSpace}pt ${frame.left}pt` }}>
        {children}
      </div>
      {frame.footer ? (
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: `${footerHeight}pt` }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- embedded data URL inside the printed page */}
          <img src={frame.footer.src} alt="" style={imageStyle} />
        </div>
      ) : null}
      {frame.pageNumbers ? (
        <div style={{ position: "absolute", right: `${frame.right}pt`, bottom: 2, font: `7.5pt ${font}`, color: "#6b7280" }}>Page 1 of 1</div>
      ) : null}
      {watermark ? (
        <div aria-hidden="true" style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none", overflow: "hidden" }}>
          <div style={{ transform: "rotate(-32deg)", font: `700 88px/1.1 ${font}`, letterSpacing: ".08em", color: "#71717a", opacity: 0.12, whiteSpace: "pre-line", textAlign: "center" }}>{watermark}</div>
        </div>
      ) : null}
    </div>
  );
}
