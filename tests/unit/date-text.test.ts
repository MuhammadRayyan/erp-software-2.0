import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { calendarWeeks, dateText, finishedDateText, parseDateText } = await import("../../src/lib/date-text");
const { Input } = await import("../../src/components/ui/input");

const TODAY = "2026-12-31";
const read = (typed: string) => parseDateText(typed, TODAY);

test("a typed date is read day first, however it is written", () => {
  for (const typed of ["3/4", "3/4/26", "3/4/2026", "03/04/2026", "3-4-26", "3.4.2026", "3 4 26", " 3 / 4 / 2026 ", "3 apr", "3apr", "3 APRIL", "3rd April, 2026", "April 3", "apr 3, 2026", "3-Apr-26", "03042026", "030426", "0304", "20260403", "2026-04-03", "2026-4-3", "2026/04/03", "٣/٤/٢٠٢٦"]) {
    assert.equal(read(typed), "2026-04-03", typed);
  }
  assert.deepEqual(["today", "Today ", "yesterday", "tomorrow"].map(read), [TODAY, TODAY, "2026-12-30", "2027-01-01"]);
  assert.deepEqual(["1 sep", "1 sept", "1 september", "31/12", "29/2/2024", "29/2/2000"].map(read), ["2026-09-01", "2026-09-01", "2026-09-01", "2026-12-31", "2024-02-29", "2000-02-29"]);
  assert.deepEqual(["1/1/00", "1/1/46", "1/1/47", "5/6/85", "050685"].map(read), ["2000-01-01", "2046-01-01", "1947-01-01", "1985-06-05", "1985-06-05"], "two digits of a year");
  assert.deepEqual(["20121220", "31011999"].map(read), ["2012-12-20", "1999-01-31"]);
});

test("what is no date is refused, never bent into one", () => {
  for (const typed of ["", " ", "12/29/2026", "31/2/2026", "29/2/2026", "29/2", "31/4", "0/1/2026", "1/0/2026", "1/13", "32/1", "5", "2026", "304", "12345", "1234567", "abc", "3 ap", "3 abc", "apr", "apr 2026", "3/4/5", "3/4/202", "3/4/20266", "3/4/26/1", "3/4/1800", "2026-04", "2026-13-01", "2026-04-31", "3/apr/x", "-", "//", "3 apr 26 10:00", "2026-04-03T00:00:00Z", "next week", "1e3"]) {
    assert.equal(read(typed), null, JSON.stringify(typed));
  }
});

test("a date with its whole year counts before the field is left, half a one doesn't", () => {
  assert.deepEqual(["2026-12-29", "29/12/2026", "29 Dec 2026", "29 dec 2026 "].map(finishedDateText), Array(4).fill("2026-12-29"));
  for (const typed of ["3/4", "3/4/26", "3/4/20", "3 apr", "2026-12-2", "0202-12-29", "today", "29122026", "31/2/2026", "2026"]) assert.equal(finishedDateText(typed), null, typed);
});

test("a date shown and read again is the same day, on every day and in every time zone", () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ["Asia/Dubai", "UTC", "America/Los_Angeles", "Pacific/Auckland"]) {
      process.env.TZ = tz;
      for (let time = Date.UTC(2023, 11, 25); time < Date.UTC(2025, 0, 5); time += 86_400_000) {
        const iso = new Date(time).toISOString().slice(0, 10);
        assert.equal(read(dateText(iso)), iso, `${tz} ${iso} ${dateText(iso)}`);
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  assert.equal(dateText("2026-12-29"), "29 Dec 2026");
  assert.deepEqual(["", "soon", "2026-02-31"].map(dateText), ["", "soon", "2026-02-31"], "anything else is shown as it is");
});

test("a month of the calendar starts on Monday and holds each of its days once", () => {
  const december = calendarWeeks("2026-12-29");
  assert.deepEqual([december[0][0], december.length, december.at(-1)!.at(-1)], ["2026-11-30", 5, "2027-01-03"]);
  assert.equal(calendarWeeks("2027-02-10").length, 4, "February 2027 is exactly four weeks");
  assert.equal(calendarWeeks("2026-08-31").length, 6);
  for (const month of ["2024-02", "2026-12", "2027-01"]) {
    const days = calendarWeeks(`${month}-15`).flat().filter((day) => day.startsWith(month));
    assert.equal(new Set(days).size, new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate());
  }
});

test("<Input type=date> shows the date in words and sends 2026-12-29", () => {
  const html = (props: object) => renderToStaticMarkup(createElement(Input, { type: "date", id: "d", ...props } as never));
  const report = html({ name: "from", defaultValue: "2026-12-29" });
  assert.match(report, /<input id="d"|id="d"/);
  assert.match(report, /value="29 Dec 2026"/);
  assert.match(report, /<input type="hidden" name="from" value="2026-12-29"/);
  assert.equal(report.match(/name="from"/g)!.length, 1);
  const plain = html({ value: "2026-01-05", onChange: () => {}, min: "2026-01-01", required: true });
  assert.ok(!plain.includes('type="hidden"') && !plain.includes('aria-invalid="') && plain.includes("required"));
  const early = html({ value: "2025-12-31", onChange: () => {}, min: "2026-01-01" });
  assert.match(early, /aria-invalid="true"/);
  assert.match(early, /role="alert">Choose a date from 01 Jan 2026\.</);
  assert.ok(!html({ value: "2025-12-31", onChange: () => {}, min: "2026-01-01", "aria-invalid": true }).includes('role="alert"'), "the form's own message is enough");
  assert.match(html({ value: "", onChange: () => {} }), /value=""/);
});
