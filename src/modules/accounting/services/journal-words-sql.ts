/**
 * The words of a ledger entry (`je`) and its lines (`jl`). An entry made by
 * hand can be reworded in a closed period, where the ledger's own rows stay as
 * they were posted: its words are read from the entry itself, put together as
 * they are when it is posted.
 */
export const manualJournalWordsSql = (journal: string) => `COALESCE(NULLIF(${journal}.narration, ''), 'Journal entry ' || ${journal}.journal_number)`;

export const LINE_WORDS_SQL = `CASE WHEN je.source_type = 'manual_journal' THEN COALESCE(
    (SELECT COALESCE(NULLIF(ml.description, ''), ${manualJournalWordsSql("mj")}) FROM manual_journals mj
      INNER JOIN manual_journal_lines ml ON ml.manual_journal_id = mj.id AND ml.position = jl.position WHERE mj.id = je.source_id),
    jl.description) ELSE jl.description END`;
