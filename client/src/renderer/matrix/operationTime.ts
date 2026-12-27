const pad = (n: number) => String(n).padStart(2, "0");

export function localMinute(date: Date) {
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Reject Date's normalization of impossible dates and skipped local hours. */
export function startInstant(
  value: unknown,
  requireZone = false,
): Date | undefined {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{3}-\d{2}-\d{2}T[0-2]\d:[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(
      value,
    )
  )
    return;
  const zoned = /(?:Z|[+-]\d{2}:\d{2})$/.test(value);
  if (requireZone && !zoned) return;
  const instant = new Date(value);
  if (!Number.isFinite(+instant)) return;
  if (
    [instant.getFullYear(), instant.getUTCFullYear()].some(
      (year) => year < 1000 || year > 9999,
    )
  )
    return;
  const wall = value.slice(0, 16);
  if (
    (zoned
      ? new Date(wall + "Z").toISOString().slice(0, 16)
      : localMinute(instant)) !== wall
  )
    return;
  return instant;
}
// Calendar coordinates are civil dates, not elapsed 24-hour intervals.
export function monthGrid(month: string): (string | null)[] {
  const first = new Date(month + "-01T00:00Z");
  const blanks = (first.getUTCDay() + 6) % 7;
  const days = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return Array.from({ length: blanks + days }, (_, i) =>
    i < blanks ? null : `${month}-${pad(i - blanks + 1)}`,
  );
}
export function shiftMonth(month: string, by: number) {
  const date = new Date(month + "-01T00:00Z");
  date.setUTCMonth(date.getUTCMonth() + by);
  return date.toISOString().slice(0, 7);
}
