/**
 * Posts one file (field "file", with any `fields` beside it) to an upload route and returns its JSON
 * answer; throws the route's own error message, or `fallbackError`.
 */
export async function uploadFile<T>(url: string, file: File, options: { maxBytes: number; tooLarge: string; fallbackError: string; fields?: Record<string, string> }): Promise<T> {
  if (file.size > options.maxBytes) throw new Error(options.tooLarge);
  const body = new FormData();
  body.set("file", file);
  for (const [name, value] of Object.entries(options.fields ?? {})) body.set(name, value);
  const response = await fetch(url, { method: "POST", body });
  const result = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || options.fallbackError);
  return result;
}
