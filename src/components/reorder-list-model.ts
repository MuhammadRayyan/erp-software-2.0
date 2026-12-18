// Pure helpers for reordering lists (ReorderList, row menus' Move up / Move down).

/** Moves one id to a new index (clamped), returning a new array. */
export function moveItem(order: readonly string[], id: string, toIndex: number): string[] {
  const from = order.indexOf(id);
  if (from === -1) return [...order];
  const result = [...order];
  result.splice(from, 1);
  const target = Math.max(0, Math.min(result.length, toIndex));
  result.splice(target, 0, id);
  return result;
}

/**
 * Moves `id` past its neighbour in `direction`, counting only the ids `shown`
 * (all when omitted), so a row moves past the row the user sees next to it
 * even when hidden ones sit between. Returns the whole new order, or null
 * when there is no shown neighbour that way.
 */
export function moveBesideShown(
  order: readonly string[],
  id: string,
  direction: "up" | "down",
  shown?: ReadonlySet<string>,
): string[] | null {
  const from = order.indexOf(id);
  if (from === -1) return null;
  const isShown = (candidate: string) => !shown || shown.has(candidate);
  if (direction === "up") {
    for (let index = from - 1; index >= 0; index -= 1) {
      if (isShown(order[index])) return moveItem(order, id, index);
    }
    return null;
  }
  for (let index = from + 1; index < order.length; index += 1) {
    // Once `id` is taken out, the neighbour sits one place earlier; going to its old index puts `id` after it.
    if (isShown(order[index])) return moveItem(order, id, index);
  }
  return null;
}

/** Whether two orders list the same ids in the same places. */
export function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}
