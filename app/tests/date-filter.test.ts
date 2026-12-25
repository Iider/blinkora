import { expect, test } from "bun:test";
import { parseDate } from "@internationalized/date";
import { datePresets, endOfLocalMinute, rangeBounds, readNoteDates } from "../src/lib/dateFilter";

test("rolling presets include today and cross months and years", () => {
  const presets = datePresets(parseDate("2027-01-03"));
  expect(presets.map(({ range }) => [range.start.toString(), range.end.toString()])).toEqual([
    ["2027-01-03", "2027-01-03"],
    ["2026-12-28", "2027-01-03"],
    ["2026-12-05", "2027-01-03"],
    ["2027-01-01", "2027-01-31"],
  ]);
});

test("the month preset includes leap day and ends at the last local microsecond", () => {
  const feb = datePresets(parseDate("2024-02-06"))[3].range;
  expect(rangeBounds(feb, "Asia/Shanghai")).toEqual({
    startDate: "2024-01-31T16:00:00.000Z",
    endDate: "2024-02-29T15:59:59.999999Z",
  });
});

test("one local date in China includes the whole day for both notes and exports", () => {
  const range = readNoteDates({ startDate: "2026-12-25", endDate: "2026-12-25" })!;
  expect(rangeBounds(range, "Asia/Shanghai")).toEqual({
    startDate: "2026-12-24T16:00:00.000Z",
    endDate: "2026-12-25T15:59:59.999999Z",
  });
});

test("day bounds follow both daylight saving transitions", () => {
  for (const [day, hours] of [["2026-03-08", 23], ["2026-11-01", 25]] as const) {
    const date = parseDate(day);
    const { startDate, endDate } = rangeBounds({ start: date, end: date }, "America/New_York");
    expect(Date.parse(endDate) - Date.parse(startDate) + 1).toBe(hours * 3_600_000);
  }
});

test("empty, reversed or malformed navigation dates do not set a filter", () => {
  expect(readNoteDates()).toBeNull();
  expect(readNoteDates({ startDate: "2026-10-05", endDate: "2026-09-01" })).toBeNull();
  expect(readNoteDates({ startDate: "2026-04-31", endDate: "2026-08-03" })).toBeNull();
});

test("a log end time includes events in the selected final minute", () => {
  const nextMidnight = new Date("2026-12-25T00:00").getTime();
  expect(Date.parse(endOfLocalMinute("2026-12-24T23:59"))).toBe(nextMidnight - 1);
  expect(endOfLocalMinute("2026-12-24T09:12")).toEndWith(":12:59.999999Z");
});
