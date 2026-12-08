export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function parsePageParam(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}
