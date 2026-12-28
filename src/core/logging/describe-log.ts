/**
 * Turns a raw log line into words an administrator can act on. Business
 * administrators get the description and a reference; the raw message, page
 * and stack stay available to platform admins as "technical details".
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
  [/client reference manifest|Failed to find Server Action|ChunkLoadError|Loading chunk|dynamically imported module/i, "The app was being updated at that moment. Reloading the page usually works."],
  [/no such (column|table)|has no column named|(column|table|relation) \S+ does not exist/i, "The database is missing an update. Ask the platform admin to apply the latest update."],
  [/SQLITE_BUSY|database is locked/i, "The database was busy. Trying again usually works."],
  [/UNIQUE constraint failed/i, "A value that must be unique was used twice (for example a number or code)."],
  [/FOREIGN KEY constraint failed/i, "A linked record is missing or still in use."],
  [/NOT NULL constraint failed|CHECK constraint failed/i, "A required value was missing or not allowed."],
  [/fetch failed|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|NetworkError|Failed to fetch/i, "An outside service could not be reached."],
  [/Invalid login|authentication failed|EAUTH|535/i, "The email server refused the sign-in."],
  [/Cannot read propert|is not a function|undefined is not|null is not/i, "A program fault (some expected data was missing). Send the details to support."],
  [/out of memory|heap/i, "The server ran low on memory."],
  [/PERMISSION_DENIED|not allowed|permission|have the right to/i, "The person did not have permission for this."],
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

// File paths of the server: absolute (any Unix root, file:// URLs, Windows
// drives, UNC shares), relative (./x/y, ../x/y), bundler (webpack-internal:///)
// and anything inside node_modules. App routes such as "/b/<id>/sales" and
// "/api/..." are left alone.
const SERVER_PATH =
  /(?<![\w.\/\]-])(?:file:\/\/|webpack-internal:\/\/\/(?:\([^)]*\)\/)?)?(?:(?!\/(?:b|api|admin|login|businesses|profile|setup)\/)\/[\w@.-]+\/|[A-Za-z]:\\|\\\\|\.{1,2}\/[\w@.-]+\/)[^\s'"`(),;]*|[^\s'"`(),;]*node_modules[^\s'"`(),;]*/g;

/** "ENOENT: open '/home/x/data/file.db'" → "ENOENT: open 'file.db'" */
export function hideServerPaths(text: string): string {
  return text.replace(SERVER_PATH, (match) => {
    const parts = match.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? "";
  });
}

/** The first line of a message, without server paths, at most 300 characters. */
function safeFirstLine(text: string): string {
  return hideServerPaths(text.split("\n")[0] ?? "").slice(0, 300);
}

/** The short identifier quoted to support: trace id, else Next.js digest, else the log row id. */
export function logReference(entry: { id: string; traceId: string | null; metadataJson?: string | null }): string {
  if (entry.traceId) return entry.traceId;
  const digest = parseLogMetadata(entry.metadataJson).digest;
  return typeof digest === "string" && digest ? digest : entry.id;
}

/**
 * Drops what a business administrator should not see (stack traces, server
 * paths, other metadata) before rows are sent to the browser. Keeps what
 * describeLog and logReference read.
 */
export function redactLogEntry<T extends { message: string; metadataJson: string | null }>(entry: T): T {
  const metadata = parseLogMetadata(entry.metadataJson);
  const kept: Record<string, unknown> = {};
  // Page addresses lose their query string; the digest is kept for the reference.
  for (const key of ["path", "page"] as const) {
    if (typeof metadata[key] === "string") kept[key] = (metadata[key] as string).split("?")[0];
  }
  if (typeof metadata.digest === "string") kept.digest = metadata.digest;
  const errorMessage = (metadata.error as { message?: unknown } | undefined)?.message;
  if (typeof errorMessage === "string") kept.error = { message: safeFirstLine(errorMessage) };
  return {
    ...entry,
    message: safeFirstLine(entry.message),
    metadataJson: Object.keys(kept).length ? JSON.stringify(kept) : null,
  };
}

export function describeLog(entry: { level: string; message: string; metadataJson?: string | null }): LogDescription {
  const metadata = parseLogMetadata(entry.metadataJson);
  const errorMessage = (metadata.error as { message?: string } | undefined)?.message ?? "";
  const text = `${entry.message}\n${errorMessage}`;
  const kind = KIND.find(([pattern]) => pattern.test(entry.message))?.[1];
  const cause = CAUSES.find(([pattern]) => pattern.test(text))?.[1];
  const path = typeof metadata.path === "string" ? metadata.path : typeof metadata.page === "string" ? metadata.page : undefined;
  return {
    title: kind ?? hideServerPaths(entry.message.split("\n")[0]).slice(0, 160),
    cause,
    where: describePath(path),
  };
}
