/**
 * Turns a raw log line into words an administrator can act on. The raw
 * message, page and stack stay available as "technical details".
 */
export interface LogDescription {
  /** What happened, e.g. "A page failed to load". */
  title: string;
  /** The likely cause in plain words, when the message is recognised. */
  cause?: string;
  /** Where it happened, e.g. "Sales › invoices", when known. */
  where?: string;
}

const CAUSES: Array<[RegExp, string]> = [
  [/no such (column|table)|has no column named|does not exist/i, "The database is missing an update. Ask the platform admin to apply the latest update."],
  [/SQLITE_BUSY|database is locked/i, "The database was busy. Trying again usually works."],
  [/UNIQUE constraint failed/i, "A value that must be unique was used twice (for example a number or code)."],
  [/FOREIGN KEY constraint failed/i, "A linked record is missing or still in use."],
  [/NOT NULL constraint failed|CHECK constraint failed/i, "A required value was missing or not allowed."],
  [/fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|NetworkError|Failed to fetch/i, "An outside service could not be reached."],
  [/Invalid login|authentication failed|EAUTH|535/i, "The email server refused the sign-in."],
  [/Cannot read propert|is not a function|undefined is not|null is not/i, "A program fault (some expected data was missing). Send the details to support."],
  [/out of memory|heap/i, "The server ran low on memory."],
  [/PERMISSION_DENIED|not allowed|permission/i, "The person did not have permission for this."],
];

const KIND: Array<[RegExp, string]> = [
  [/^Unhandled error in render/i, "A page failed to load"],
  [/^Unhandled error in (route|api)/i, "A request failed"],
  [/^Unhandled error in action/i, "An action failed"],
  [/^Unhandled error in (proxy|middleware)/i, "A request was stopped"],
  [/^Action failed/i, "An action failed"],
  [/^Browser error/i, "Something failed in the browser"],
];

/** "/b/<id>/sales/invoices/<uuid>/edit" → "Sales › invoices › edit" */
export function describePath(path: string | undefined | null): string | undefined {
  if (!path) return undefined;
  const parts = path
    .split("?")[0]
    .split("/")
    .filter(Boolean);
  const start = parts[0] === "b" ? 2 : 0;
  const words = parts
    .slice(start)
    .filter((part) => !/^[0-9a-f-]{16,}$/i.test(part) && !part.startsWith("["))
    .map((part) => part.replace(/-/g, " "));
  if (words.length === 0) return undefined;
  words[0] = words[0].charAt(0).toUpperCase() + words[0].slice(1);
  return words.join(" › ");
}

export function parseLogMetadata(metadataJson: string | null | undefined): Record<string, unknown> {
  if (!metadataJson) return {};
  try {
    const parsed = JSON.parse(metadataJson);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function describeLog(entry: { level: string; message: string; metadataJson?: string | null }): LogDescription {
  const metadata = parseLogMetadata(entry.metadataJson);
  const errorMessage = (metadata.error as { message?: string } | undefined)?.message ?? "";
  const text = `${entry.message}\n${errorMessage}`;
  const kind = KIND.find(([pattern]) => pattern.test(entry.message))?.[1];
  const cause = CAUSES.find(([pattern]) => pattern.test(text))?.[1];
  const path = typeof metadata.path === "string" ? metadata.path : typeof metadata.page === "string" ? metadata.page : undefined;
  return {
    title: kind ?? entry.message.split("\n")[0].slice(0, 160),
    cause,
    where: describePath(path),
  };
}
