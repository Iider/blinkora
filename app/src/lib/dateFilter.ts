import { endOfMonth, getLocalTimeZone, parseDate, startOfMonth, type CalendarDate } from "@internationalized/date";

export type FilterRange = { start: CalendarDate; end: CalendarDate };

export function datePresets(today: CalendarDate) {
  return [
    { label: "today", range: { start: today, end: today } },
    { label: "date-filter-last-7", range: { start: today.subtract({ days: 6 }), end: today } },
    { label: "date-filter-last-30", range: { start: today.subtract({ days: 29 }), end: today } },
    { label: "date-filter-month", range: { start: startOfMonth(today), end: endOfMonth(today) } },
  ];
}

export function readNoteDates(dates?: { startDate: string; endDate: string }): FilterRange | null {
  if (!dates?.startDate || !dates.endDate) return null;
  try {
    const start = parseDate(dates.startDate);
    const end = parseDate(dates.endDate);
    return start.compare(end) <= 0 ? { start, end } : null;
  } catch {
    return null;
  }
}

// Queries use inclusive microsecond timestamps. Count calendar days in local
// time, since a day crossing a daylight saving change need not last 24 hours.
function inclusiveEnd(exclusiveEnd: number) {
  return new Date(exclusiveEnd - 1).toISOString().replace(/999Z$/, "999999Z");
}

export function rangeBounds(range: FilterRange, zone = getLocalTimeZone()) {
  return {
    startDate: range.start.toDate(zone).toISOString(),
    endDate: inclusiveEnd(range.end.add({ days: 1 }).toDate(zone).getTime()),
  };
}

export function endOfLocalMinute(value: string) {
  return inclusiveEnd(new Date(value).getTime() + 60_000);
}
