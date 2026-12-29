/** Whether this server can read bills: it has the key of its reader. Without one nothing about it shows; the platform admin sees it in System health. */
export function billReaderConfigured() {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}
