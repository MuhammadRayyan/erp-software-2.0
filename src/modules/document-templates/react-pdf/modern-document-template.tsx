/* eslint-disable jsx-a11y/alt-text */
import { Document, Page, Text, View, StyleSheet, Image } from "@react-pdf/renderer";
import { sharedStyles, colors, getLogoDimensions, getFontScale } from "./primitives";
import type { TemplateSettings } from "../template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "../types";
import { taxIdLabel } from "@/modules/tax/trn-validation";
import { documentWatermark } from "../document-watermark";
import { standardDueText } from "../due-date";
import { PdfContentSections, PdfTermsSections, PdfTotalInWords } from "./section-blocks";

export type { DocumentTemplateData, DocumentTemplateVariant };

const styles = StyleSheet.create({
  ...sharedStyles,
  invoiceTitle: { fontSize: 22, fontWeight: "heavy", letterSpacing: 0.5, lineHeight: 1.25, marginBottom: 4 },
  customerName: { fontSize: 11, fontWeight: "heavy" },
});

export function ModernDocumentTemplate({ data, settings, variant }: { data: DocumentTemplateData; settings: TemplateSettings; variant: DocumentTemplateVariant }) {
  const primaryColor = settings.primaryColor || colors.text;
  const activeLogo = settings.logoUrl || data.logoUrl;
  const logoDims = getLogoDimensions(settings.logoSize);
  const fontScale = getFontScale(settings.fontSize);
  const sectionTheme = { accent: primaryColor, body: fontScale.body, small: fontScale.table };
  const watermark = documentWatermark(data.status, settings.watermarkText, data.trial);

  const showNotes = settings.showNotes !== false && !!data.notes;
  const showTerms = settings.showPaymentTerms !== false && !!data.terms && !data.termsSections?.length;
  const hasDiscount = settings.showDiscountColumn !== false && data.lines.some((l) => l.discount);
  const hasTax = variant.showTax && settings.showTaxColumn !== false && data.lines.some((l) => l.tax);
  const hasProject = settings.showProjectColumn && data.lines.some((l) => l.project);

  const shouldHideHeader = settings.letterheadMode === "preprinted" || settings.hideDigitalHeader;
  const shouldHideFooter = settings.letterheadMode === "preprinted" || settings.hideDigitalFooter;

  const pagePadding = {
    paddingTop: settings.marginTop ?? 40,
    paddingBottom: settings.marginBottom ?? 40,
    paddingLeft: settings.marginLeft ?? 40,
    paddingRight: settings.marginRight ?? 40,
  };

  const descLabel = settings.customDescriptionLabel || "Description";
  const qtyLabel = settings.customQuantityLabel || "Qty";
  const rateLabel = settings.customUnitPriceLabel || "Unit Price";
  const discLabel = settings.customDiscountLabel || "Discount";
  const taxLabel = settings.customTaxLabel || "Tax";
  const amountLabel = settings.customAmountLabel || "Amount";

  return (
    <Document>
      <Page size="A4" style={[styles.page, pagePadding, { fontFamily: settings.fontName, fontSize: fontScale.body }]}>
        {/* Optional Full-Page Background Letterhead Overlay */}
        {settings.letterheadMode === "background" && settings.letterheadBackgroundUrl && (
          <Image
            src={settings.letterheadBackgroundUrl}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              width: "100%",
              height: "100%",
            }}
            fixed
          />
        )}

        {/* Optional Watermark */}
        {watermark && (
          // A trial's TRIAL mark repeats on every page.
          <View fixed={Boolean(data.trial)} style={{ position: "absolute", top: 280, left: 40, right: 40, opacity: 0.07, transform: "rotate(-32deg)", alignItems: "center" }}>
            <Text style={{ textAlign: "center", fontSize: 72, fontWeight: "heavy", color: data.status === "superseded" ? "red" : primaryColor }}>
              {watermark}
            </Text>
          </View>
        )}

        {/* Optional Header Banner Image (when not in preprinted mode) */}
        {!shouldHideHeader && settings.headerImageUrl && (
          <Image src={settings.headerImageUrl} style={{ width: "100%", height: "auto", marginBottom: 16 }} />
        )}

        {/* Header Section */}
        <View style={[styles.header, { marginBottom: fontScale.gap }]}>
          <View style={{ flex: 1 }}>
            {!shouldHideHeader ? (
              <>
                {activeLogo && (
                  <View style={{ marginBottom: 6, alignItems: settings.logoPosition === "center" ? "center" : settings.logoPosition === "right" ? "flex-end" : "flex-start" }}>
                    <Image src={activeLogo} style={{ width: logoDims.width, height: logoDims.height, objectFit: "contain" }} />
                  </View>
                )}
                <Text style={{ fontSize: 13, color: primaryColor, fontWeight: "heavy" }}>{data.companyName}</Text>
                {settings.showCompanyAddress !== false && data.companyAddress && (
                  <Text style={{ fontSize: fontScale.subtext, color: colors.muted, maxWidth: 260, marginTop: 2 }}>{data.companyAddress}</Text>
                )}
                {settings.showCompanyTrn !== false && data.sellerTrn && (
                  <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 1 }}>TRN: {data.sellerTrn}</Text>
                )}
                {data.companyEmail && (
                  <Text style={{ fontSize: fontScale.subtext, color: colors.muted }}>{data.companyEmail}</Text>
                )}
                {settings.headerText && (
                  <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 2 }}>{settings.headerText}</Text>
                )}
              </>
            ) : null}
          </View>

          <View style={{ alignItems: "flex-end", minWidth: 160 }}>
            <Text style={[styles.invoiceTitle, { color: primaryColor }]}>{variant.title}</Text>
            {data.titleNote && <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 2 }}>{data.titleNote}</Text>}
            <Text style={{ fontSize: 11, fontWeight: "heavy", marginTop: 4 }}>{data.invoiceNumber}</Text>
            <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 2 }}>Date: {data.invoiceDate}</Text>
            {data.revisedDate && <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 1 }}>Revised: {data.revisedDate}</Text>}
            {variant.showDueDate && data.dueDate && data.dueDate !== "-" && (
              <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 1 }}>{standardDueText(data)}</Text>
            )}
            {settings.showReferences !== false && data.references?.map((entry) => (
              <Text key={entry.label} style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 1 }}>{entry.label}: {entry.value}</Text>
            ))}
          </View>
        </View>

        {/* Customer / Party Section */}
        <View style={{ marginBottom: fontScale.gap, paddingBottom: 8, borderBottomWidth: 0.5, borderBottomColor: colors.border }}>
          <Text style={styles.sectionTitle}>{variant.partyLabel}</Text>
          <Text style={styles.customerName}>{data.customerName}</Text>
          {data.customerAddress && (
            <Text style={{ fontSize: fontScale.subtext, color: colors.muted, maxWidth: 280, marginTop: 2 }}>
              {data.customerAddress}
            </Text>
          )}
          {variant.showBuyerTrn && settings.showCustomerTrn !== false && data.customerTrn && (
            <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 1 }}>{taxIdLabel(data.customerTrn)}: {data.customerTrn}</Text>
          )}
          {data.customerEmail && (
            <Text style={{ fontSize: fontScale.subtext, color: colors.muted, marginTop: 1 }}>{data.customerEmail}</Text>
          )}
        </View>

        {/* Quote sections placed above the line items */}
        {data.subject && (
          <Text style={{ fontSize: fontScale.table + 0.5, marginBottom: fontScale.gap * 0.6 }}>
            <Text style={{ fontWeight: "heavy" }}>{data.subjectLabel ?? "Subject"}: </Text>
            {data.subject}
          </Text>
        )}

        <PdfContentSections sections={data.contentSections} placement="above" theme={sectionTheme} />

        {/* Line Items Table */}
        <View style={styles.table}>
          <View style={styles.tableHeaderRow}>
            <Text style={[styles.tableCell, { flex: 4, fontWeight: "heavy", color: primaryColor }]}>{descLabel}</Text>
            {hasProject && <Text style={[styles.tableCell, { flex: 1.5, fontWeight: "heavy", color: primaryColor }]}>Project</Text>}
            <Text style={[styles.tableCell, { flex: 1, textAlign: "right", fontWeight: "heavy", color: primaryColor }]}>{qtyLabel}</Text>
            <Text style={[styles.tableCell, { flex: 1.4, textAlign: "right", fontWeight: "heavy", color: primaryColor }]}>{rateLabel}</Text>
            {hasDiscount && <Text style={[styles.tableCell, { flex: 1.2, textAlign: "right", fontWeight: "heavy", color: primaryColor }]}>{discLabel}</Text>}
            {hasTax && <Text style={[styles.tableCell, { flex: 1.2, textAlign: "right", fontWeight: "heavy", color: primaryColor }]}>{taxLabel}</Text>}
            <Text style={[styles.tableCell, { flex: 1.5, textAlign: "right", fontWeight: "heavy", color: primaryColor }]}>{amountLabel}</Text>
          </View>

          {data.lines.map((line, i) => (
            <View key={i} style={styles.tableRow} wrap={false}>
              <View style={[styles.tableCell, { flex: 4 }]}>
                <Text style={{ fontSize: fontScale.table }}>{line.description}</Text>
                  {line.note && <Text style={{ fontSize: Math.max(6.5, fontScale.table - 1), color: colors.muted, marginTop: 1.5 }}>{line.note}</Text>}
                {settings.showCustomFields !== false && line.customFields && line.customFields.length > 0 && (
                  <Text style={{ fontSize: Math.max(6.5, fontScale.table - 1.5), color: colors.muted, marginTop: 1.5 }}>
                    {line.customFields.map((cf) => `${cf.name}: ${cf.value}`).join("  •  ")}
                  </Text>
                )}
              </View>
              {hasProject && <Text style={[styles.tableCell, { flex: 1.5, fontSize: fontScale.table, color: colors.muted }]}>{line.project || "-"}</Text>}
              <Text style={[styles.tableCell, { flex: 1, textAlign: "right", fontSize: fontScale.table }]}>{line.unit ? `${line.quantity} ${line.unit}` : line.quantity}</Text>
              <Text style={[styles.tableCell, { flex: 1.4, textAlign: "right", fontSize: fontScale.table }]}>{line.unitPrice}</Text>
              {hasDiscount && <Text style={[styles.tableCell, { flex: 1.2, textAlign: "right", fontSize: fontScale.table }]}>{line.discount || "-"}</Text>}
              {hasTax && <Text style={[styles.tableCell, { flex: 1.2, textAlign: "right", fontSize: fontScale.table }]}>{line.tax || "-"}</Text>}
              <Text style={[styles.tableCell, { flex: 1.5, textAlign: "right", fontSize: fontScale.table, fontWeight: "heavy" }]}>{line.amount}</Text>
            </View>
          ))}
        </View>

        {/* Totals Section */}
        <View style={styles.totals} wrap={false}>
          {!data.onlyExtraTotals && (
          <>
          <View style={styles.totalsRow}>
            <Text style={{ color: colors.muted }}>Subtotal</Text>
            <Text>{data.subtotal}</Text>
          </View>
          {data.discount ? (
            <>
            <View style={styles.totalsRow}>
              <Text style={{ color: colors.muted }}>{data.discountLabel}</Text>
              <Text>-{data.discount}</Text>
            </View>
            <View style={styles.totalsRow}>
              <Text style={{ color: colors.muted }}>Taxable amount</Text>
              <Text>{data.taxableAmount}</Text>
            </View>
            </>
          ) : null}
          {variant.showTax && (
            <View style={styles.totalsRow}>
              <Text style={{ color: colors.muted }}>VAT</Text>
              <Text>{data.tax}</Text>
            </View>
          )}
          <View style={[styles.totalsRow, { borderTopWidth: 1.5, borderTopColor: primaryColor, paddingTop: 6, marginTop: 4 }]}>
            <Text style={{ fontWeight: "heavy", fontSize: 11, color: primaryColor }}>{variant.totalLabel}</Text>
            <Text style={{ fontWeight: "heavy", fontSize: 11, color: primaryColor }}>{data.total}</Text>
          </View>
          </>
          )}
          {data.extraTotals?.map((row, index) => (
            <View style={styles.totalsRow} key={index}>
              <Text style={row.strong ? { fontWeight: "heavy", fontSize: 11, color: primaryColor } : { fontSize: 9 }}>{row.label}</Text>
              <Text style={row.strong ? { fontWeight: "heavy", fontSize: 11, color: primaryColor } : { fontSize: 9 }}>{row.value}</Text>
            </View>
          ))}
          {settings.showForeign !== false && data.foreignDetail && (
            <Text style={{ fontSize: 7.5, color: colors.muted, marginTop: 6, textAlign: "right" }}>
              {data.foreignDetail}
            </Text>
          )}
          {data.reverseChargeNote && (
            <Text style={{ fontSize: 7.5, color: colors.muted, marginTop: 4, textAlign: "right" }}>
              {data.reverseChargeNote}
            </Text>
          )}
        </View>

        <PdfTotalInWords text={data.totalInWords} size={fontScale.subtext} />

        {/* Quote sections placed below the line items */}
        <PdfContentSections sections={data.contentSections} placement="below" theme={sectionTheme} />

        {/* Structured Payment & Bank Remittance Box */}
        {variant.showBank && settings.showPaymentInstructions && (data.bank || settings.paymentInstructions) && (
          <View style={{ marginTop: 14, padding: 8, backgroundColor: colors.surface, borderWidth: 0.5, borderColor: colors.border, borderRadius: 4 }} wrap={false}>
            <Text style={[styles.sectionTitle, { color: primaryColor, marginBottom: 4 }]}>Payment & Bank Remittance</Text>
            {(data.bank?.bankName || data.bank?.iban || data.bank?.accountNumber) && (
              <View style={{ marginBottom: 4 }}>
                {data.bank?.bankName && (
                  <View style={{ flexDirection: "row", marginBottom: 1.5 }}>
                    <Text style={{ width: 85, fontSize: fontScale.subtext, color: colors.muted }}>Bank Name:</Text>
                    <Text style={{ fontSize: fontScale.subtext, fontWeight: "heavy", color: colors.text }}>{data.bank?.bankName}</Text>
                  </View>
                )}
                {data.bank?.accountName && (
                  <View style={{ flexDirection: "row", marginBottom: 1.5 }}>
                    <Text style={{ width: 85, fontSize: fontScale.subtext, color: colors.muted }}>Account Name:</Text>
                    <Text style={{ fontSize: fontScale.subtext, color: colors.text }}>{data.bank?.accountName}</Text>
                  </View>
                )}
                {data.bank?.accountNumber && (
                  <View style={{ flexDirection: "row", marginBottom: 1.5 }}>
                    <Text style={{ width: 85, fontSize: fontScale.subtext, color: colors.muted }}>Account No:</Text>
                    <Text style={{ fontSize: fontScale.subtext, color: colors.text }}>{data.bank?.accountNumber}</Text>
                  </View>
                )}
                {data.bank?.iban && (
                  <View style={{ flexDirection: "row", marginBottom: 1.5 }}>
                    <Text style={{ width: 85, fontSize: fontScale.subtext, color: colors.muted }}>IBAN:</Text>
                    <Text style={{ fontSize: fontScale.subtext, fontWeight: "heavy", color: colors.text }}>{data.bank?.iban}</Text>
                  </View>
                )}
                {data.bank?.swiftBic && (
                  <View style={{ flexDirection: "row", marginBottom: 1.5 }}>
                    <Text style={{ width: 85, fontSize: fontScale.subtext, color: colors.muted }}>SWIFT / BIC:</Text>
                    <Text style={{ fontSize: fontScale.subtext, color: colors.text }}>{data.bank?.swiftBic}</Text>
                  </View>
                )}
              </View>
            )}
            {settings.paymentInstructions && (
              <Text style={{ fontSize: fontScale.subtext, color: colors.text }}>{settings.paymentInstructions}</Text>
            )}
          </View>
        )}

        {/* Notes / Remarks */}
        {showNotes && (
          <View style={{ marginTop: 12, padding: 8, backgroundColor: colors.surface, borderRadius: 4 }} wrap={false}>
            <Text style={[styles.sectionTitle, { marginBottom: 3 }]}>Notes / Remarks</Text>
            <Text style={{ fontSize: fontScale.subtext, color: colors.text }}>{data.notes}</Text>
          </View>
        )}

        {/* Terms & Conditions */}
        {showTerms && (
          <View style={{ marginTop: 10, padding: 8, backgroundColor: colors.surface, borderRadius: 4 }} wrap={false}>
            <Text style={[styles.sectionTitle, { marginBottom: 3 }]}>Terms & Conditions</Text>
            <Text style={{ fontSize: fontScale.subtext, color: colors.muted }}>{data.terms}</Text>
          </View>
        )}

        {/* Terms & conditions sections (quotes) */}
        <PdfTermsSections sections={data.termsSections} theme={sectionTheme} />

        {/* Custom Fields */}
        {settings.showCustomFields && data.customFields && data.customFields.length > 0 && (
          <View style={{ marginTop: 12, padding: 8, backgroundColor: colors.surface, borderRadius: 4 }} wrap={false}>
            <Text style={[styles.sectionTitle, { marginBottom: 4 }]}>Additional Information</Text>
            {data.customFields.map((field) => (
              <View key={field.name} style={{ flexDirection: "row", marginBottom: 2 }}>
                <Text style={{ flex: 1, fontSize: fontScale.subtext, color: colors.muted }}>{field.name}</Text>
                <Text style={{ flex: 2, fontSize: fontScale.subtext, color: colors.text }}>{field.value}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Single or Dual Signature Block */}
        {settings.showSignatureBlock && (
          <View style={{ marginTop: 20, flexDirection: "row", justifyContent: settings.signatureLayout === "dual" ? "space-between" : "flex-end" }} wrap={false}>
            {settings.signatureLayout === "dual" && (
              <View style={{ alignItems: "center", minWidth: 160 }}>
                {settings.secondarySignatureImageUrl && (
                  <Image src={settings.secondarySignatureImageUrl} style={{ width: 120, height: 38, objectFit: "contain", marginBottom: 4 }} />
                )}
                <View style={{ width: 160, borderBottomWidth: 1, borderBottomColor: colors.borderStrong, marginBottom: 4, height: settings.secondarySignatureImageUrl ? 0 : 30 }} />
                <Text style={{ fontSize: fontScale.subtext, fontWeight: "heavy", color: colors.muted }}>
                  {settings.secondarySignatureLabel || "Prepared By"}
                </Text>
              </View>
            )}
            <View style={{ alignItems: "center", minWidth: 160 }}>
              {settings.signatureImageUrl && (
                <Image src={settings.signatureImageUrl} style={{ width: 120, height: 38, objectFit: "contain", marginBottom: 4 }} />
              )}
              <View style={{ width: 160, borderBottomWidth: 1, borderBottomColor: colors.borderStrong, marginBottom: 4, height: settings.signatureImageUrl ? 0 : 30 }} />
              <Text style={{ fontSize: fontScale.subtext, fontWeight: "heavy", color: colors.muted }}>
                {settings.signatureLabel || "Authorized Signatory"}
              </Text>
            </View>
          </View>
        )}

        {/* Optional Footer Banner Image */}
        {!shouldHideFooter && settings.footerImageUrl && (
          <Image src={settings.footerImageUrl} style={{ width: "100%", height: "auto", marginTop: 16 }} />
        )}

        {/* Footer Text */}
        {!shouldHideFooter && settings.footerText && (
          <Text style={styles.footer}>{settings.footerText}</Text>
        )}

        {/* Dynamic Page Numbering */}
        {settings.showPageNumbers !== false && (
          <Text
            style={{
              position: "absolute",
              bottom: Math.max(10, (settings.marginBottom ?? 40) - 26),
              right: settings.marginRight ?? 40,
              fontSize: 7.5,
              color: colors.muted,
            }}
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
            fixed
          />
        )}
      </Page>
    </Document>
  );
}
