/**
 * Longest line description on sales and purchase documents. Descriptions can run
 * to several lines (as in Manager.io). E-invoices carry the full text as the line
 * description (IBT-154, no length limit in PINT AE); the item name (IBT-153) uses
 * the first line, capped separately at 200 characters.
 */
export const LINE_DESCRIPTION_MAX = 2_000;
