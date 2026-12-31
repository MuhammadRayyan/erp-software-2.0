import type Database from "better-sqlite3";

/** For a test about other currencies than the business's own: a business starts with them off. */
export const setOtherCurrencies = (sqlite: Database.Database, on = true) => sqlite.prepare("UPDATE business_currency_settings SET other_currencies = ? WHERE id = 'default'").run(on ? 1 : 0);
