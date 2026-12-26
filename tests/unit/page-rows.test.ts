import assert from "node:assert/strict";
import { test } from "node:test";
import { pageRows, REPORT_PAGE_SIZE } from "../../src/lib/page-rows";

const rows = Array.from({ length: 250 }, (_, index) => index);

test("a report shows one page of its rows, and the last page for a page past the end", () => {
  const first = pageRows(rows, {});
  assert.deepEqual([first.rows.length, first.rows[0], first.info], [REPORT_PAGE_SIZE, 0, { page: 1, pageSize: REPORT_PAGE_SIZE, total: 250, totalPages: 3 }]);
  assert.deepEqual(pageRows(rows, { page: "3" }).rows, rows.slice(200));
  assert.equal(pageRows(rows, { page: "99" }).info.page, 3);
  for (const page of ["0", "-1", "x", "1.5"]) assert.equal(pageRows(rows, { page }).info.page, 1, page);
});

test("every row is on exactly one page, whatever the page size", () => {
  for (const pageSize of ["25", "50", "100", "200", "7"]) {
    const pages = pageRows(rows, { pageSize }).info.totalPages;
    const all = Array.from({ length: pages }, (_, index) => pageRows(rows, { pageSize, page: String(index + 1) }).rows).flat();
    assert.deepEqual(all, rows, pageSize);
  }
});

test("an empty report has one empty page, and the filters stay in the pager's address", () => {
  assert.deepEqual(pageRows([], { page: "4" }).info, { page: 1, pageSize: REPORT_PAGE_SIZE, total: 0, totalPages: 1 });
  assert.equal(pageRows(rows, { dateFrom: "2026-01-01", accountId: "", tag: ["a", "b"], page: "2" }).searchParams.toString(), "dateFrom=2026-01-01&page=2");
});
