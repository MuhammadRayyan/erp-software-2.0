/**
 * Posts one file (field "file") to an upload route and returns its JSON
 * answer; throws the route's own error message, or `fallbackError`.
 */
export async function uploadFile<T>(url: string, file: File, options: { maxBytes: number; tooLarge: string; fallbackError: string }): Promise<T> {
  if (file.size > options.maxBytes) throw new Error(options.tooLarge);
  const body = new FormData();
  body.set("file", file);
  const response = await fetch(url, { method: "POST", body });
  const result = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || options.fallbackError);
  return result;
}
