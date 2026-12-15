import {
  columnOrderingFeature,
  columnVisibilityFeature,
  createPaginatedRowModel,
  createSortedRowModel,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFns,
  tableFeatures,
} from "@tanstack/react-table";

/**
 * TanStack Table v9 features for list tables rendered by `<DataTable />`.
 * Row-model factories are stateless (each table builds its own memos), so these
 * objects are safe to share across tables.
 */

/** Lists whose rows are already sorted and paged by the server (`manualSorting`). */
export const serverListTableFeatures = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  columnVisibilityFeature,
  columnOrderingFeature,
  sortFns,
});

/** Lists that sort and paginate the loaded rows in the browser. */
export const clientListTableFeatures = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  columnVisibilityFeature,
  columnOrderingFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns,
});
