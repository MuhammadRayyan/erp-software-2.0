"use client";

import { useState } from "react";
import { ClientListPagination } from "@/components/list-pagination";
import { pageRows } from "@/lib/page-rows";

/** One page of a list that is already in the browser, and its pager when there is more than one. */
export function useRowsPage<T>(all: readonly T[]) {
  const [state, setState] = useState<{ page: number; pageSize?: number }>({ page: 1 });
  const { rows, info } = pageRows(all, { page: String(state.page), pageSize: state.pageSize?.toString() });
  const pager = info.total > info.pageSize || state.pageSize
    ? <ClientListPagination info={info} onPageChange={(page) => setState({ ...state, page })} onPageSizeChange={(pageSize) => setState({ page: 1, pageSize })} />
    : null;
  return { rows, pager };
}
