import assert from "node:assert/strict";
import { test } from "node:test";
import { pageAgeMs } from "../../src/components/use-live-refresh";

test("a page's age does not depend on the computer's clock being right", () => {
  // This computer's clock is ten minutes ahead of the server's.
  const ahead = 600_000;
  const server = 1_800_000_000_000;
  assert.equal(pageAgeMs(server, server + ahead + 80), 0, "the first page seen counts as new");
  assert.equal(pageAgeMs(server + 5_000, server + 5_000 + ahead + 40), 0, "a page that arrives faster is new too");
  assert.equal(pageAgeMs(server + 5_000, server + 5_000 + ahead + 40 + 20_000), 20_000, "opened from memory 20 seconds later");
  assert.equal(pageAgeMs(server + 60_000, server + 60_000 + ahead + 100), 60, "the next page is new again");
});
