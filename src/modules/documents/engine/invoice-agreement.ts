import "server-only";

import type Database from "better-sqlite3";
import type { FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { PROFORMA_COLUMNS } from "@/modules/documents/engine/order-invoicing";

type Sqlite = Database.Database;

export type AgreedLine = { agreement: string; itemId: string | null; description: string; currencyCode: string; quantityMicros: number; unitPriceMinor: number; netMinor: number };

/**
 * What each of these invoices without an order was made from, by invoice: its
 * quote (the id of the first revision, so all revisions are one), else its pro
 * forma. Invoices made from neither are left out. A corrected copy belongs
 * where the invoice it replaces does.
 */
export function agreementsOf(sqlite: Sqlite, side: FulfilmentSide, invoiceIds: readonly string[]): Map<string, string> {
  const o = side.order;
  const { table: proformas, quoteColumn, invoiceColumn } = PROFORMA_COLUMNS[o.party];
  const rows = sqlite.prepare(`WITH RECURSIVE chain(id, at, step) AS (
      SELECT i.id, i.id, 0 FROM ${o.invoices} i WHERE i.id IN (SELECT value FROM json_each(?)) AND i.${o.invoiceOrder} IS NULL
      UNION ALL SELECT chain.id, r.${o.replaces}, step + 1 FROM chain INNER JOIN ${o.invoices} r ON r.id = chain.at WHERE r.${o.replaces} IS NOT NULL),
    links AS (SELECT chain.id, step, ${o.quoteColumn ? `si.${o.quoteColumn}` : "NULL"} AS quote,
        COALESCE((SELECT p.id FROM ${proformas} p WHERE p.id = si.${o.invoiceProforma} AND p.${o.party} = si.${o.party}), (SELECT p.id FROM ${proformas} p WHERE p.${invoiceColumn} = si.id)) AS proforma,
        (SELECT d.${side.documentQuote} FROM ${side.documents} d WHERE d.${side.documentInvoice} = si.id AND d.${side.documentQuote} IS NOT NULL AND d.document_status <> 'void') AS delivered
      FROM chain INNER JOIN ${o.invoices} si ON si.id = chain.at)
    SELECT links.id, COALESCE(q.root_quote_id, q.id, links.proforma) AS agreement
    FROM links LEFT JOIN ${proformas} p ON p.id = links.proforma LEFT JOIN ${o.quote.table} q ON q.id = COALESCE(links.quote, p.${quoteColumn}, links.delivered)
    ORDER BY links.step`).all(JSON.stringify(invoiceIds)) as { id: string; agreement: string | null }[];
  const agreements = new Map<string, string>();
  for (const { id, agreement } of rows) if (agreement && !agreements.has(id)) agreements.set(id, agreement);
  return agreements;
}

/** Every invoice without an order that was made from these quotes and pro formas, void ones too, with the one it belongs to. */
export function invoicesOfAgreements(sqlite: Sqlite, side: FulfilmentSide, agreements: Iterable<string>): Map<string, string> {
  const o = side.order;
  const { table: proformas, quoteColumn, invoiceColumn } = PROFORMA_COLUMNS[o.party];
  const named = new Set(agreements);
  const ids = sqlite.prepare(`WITH RECURSIVE named(id) AS (SELECT value FROM json_each(?)),
      quotes(id) AS (SELECT id FROM named UNION SELECT q.id FROM named CROSS JOIN ${o.quote.table} q ON q.root_quote_id = named.id),
      pf(id, invoice) AS (SELECT p.id, p.${invoiceColumn} FROM named CROSS JOIN ${proformas} p ON p.id = named.id
        UNION SELECT p.id, p.${invoiceColumn} FROM quotes CROSS JOIN ${proformas} p ON p.${quoteColumn} = quotes.id),
      made(id) AS (SELECT invoice FROM pf WHERE invoice IS NOT NULL
        UNION SELECT i.id FROM pf CROSS JOIN ${o.invoices} i ON i.${o.invoiceProforma} = pf.id
        ${o.quoteColumn ? `UNION SELECT i.id FROM quotes CROSS JOIN ${o.invoices} i ON i.${o.quoteColumn} = quotes.id` : ""}
        UNION SELECT d.${side.documentInvoice} FROM quotes CROSS JOIN ${side.documents} d ON d.${side.documentQuote} = quotes.id WHERE d.${side.documentInvoice} IS NOT NULL
        UNION SELECT r.id FROM made CROSS JOIN ${o.invoices} r ON r.${o.replaces} = made.id)
    SELECT id FROM made`).pluck().all(JSON.stringify([...named])) as string[];
  return new Map([...agreementsOf(sqlite, side, ids)].filter(([, agreement]) => named.has(agreement)));
}

/** What was agreed: the lines of these pro formas, and of the revision in force of these quotes. One read each for all of them. */
export function agreedLines(sqlite: Sqlite, side: FulfilmentSide, agreements: Iterable<string>): AgreedLine[] {
  const ids = JSON.stringify([...new Set(agreements)]);
  const { table: proformas } = PROFORMA_COLUMNS[side.order.party];
  const { table: quotes, lineTable, lineParent } = side.quote;
  const columns = `l.item_id AS itemId, l.description, d.currency_code AS currencyCode, l.quantity_micros AS quantityMicros, l.unit_price_minor AS unitPriceMinor, l.net_amount_minor AS netMinor`;
  return [
    ...sqlite.prepare(`SELECT COALESCE(d.root_quote_id, d.id) AS agreement, ${columns} FROM json_each(?) j CROSS JOIN ${quotes} d ON (d.id = j.value OR d.root_quote_id = j.value) AND d.is_latest_revision = 1
      INNER JOIN ${lineTable} l ON l.${lineParent} = d.id ORDER BY d.id, l.position`).all(ids) as AgreedLine[],
    ...sqlite.prepare(`SELECT d.id AS agreement, ${columns} FROM json_each(?) j CROSS JOIN ${proformas} d ON d.id = j.value
      INNER JOIN ${proformas.replace(/s$/, "_lines")} l ON l.proforma_id = d.id ORDER BY d.id, l.position`).all(ids) as AgreedLine[],
  ];
}
