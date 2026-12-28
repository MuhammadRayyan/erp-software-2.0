const LIST = /mso-list|MsoListParagraph|<li[\s>]/i;

/**
 * Whether what is pasted is a block of cells (Excel, Google Sheets, a Word
 * table), which fills the grid. A bulleted list from Word has tabs too, after
 * its bullets, but is text.
 */
export function isCellsPaste(data: DataTransfer | null): boolean {
  if (!data?.getData("text/plain").includes("\t")) return false;
  const html = data.getData("text/html");
  return /<table[\s>]/i.test(html) || !LIST.test(html);
}

/** Whether the clipboard holds a list as formatted text. */
export function isListPaste(data: DataTransfer | null): boolean {
  return Boolean(data) && !isCellsPaste(data) && LIST.test(data!.getData("text/html"));
}
