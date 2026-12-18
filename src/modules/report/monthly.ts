/**
 * The month strip every report carries.
 *
 * Its window is deliberately *not* the report's own filter. A sales head looking at last
 * month's leads still wants six months of context beside them — that comparison is the whole
 * point of the strip, and tying it to the page filter would collapse it to a single bar
 * exactly when someone narrows in to look at something.
 */

/** Months are keyed "YYYY-MM" so `$dateToString` output sorts and joins directly. */
export type MonthKey = string;

function keyOf(date: Date): MonthKey {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * The first instant of the month `count - 1` months before this one — the `$gte` for the
 * strip's aggregation.
 *
 * UTC throughout, matching `$dateToString`'s default, so a booking made late on the 31st in
 * IST lands in the same bucket on both sides. The alternative is a month boundary that
 * disagrees with itself between the query and the labels.
 */
export function monthWindowStart(count: number, now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1), 1, 0, 0, 0, 0));
}

/** The keys the strip covers, oldest first. */
export function monthKeys(count: number, now = new Date()): MonthKey[] {
  const keys: MonthKey[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    keys.push(keyOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));
  }
  return keys;
}

/**
 * Lays aggregation rows onto the full run of months, filling the gaps with zeroes.
 *
 * A month nobody booked anything in has to appear as an empty column. Left out, the chart
 * closes the gap and draws a flat line across a dead quarter — the one shape a trend chart
 * exists to show.
 */
export function fillMonths<T extends Record<string, number>>(
  count: number,
  rows: Array<{ month: MonthKey } & Partial<T>>,
  zero: T,
  now = new Date()
): Array<{ month: MonthKey } & T> {
  const found = new Map(rows.map((row) => [row.month, row]));
  return monthKeys(count, now).map((month) => {
    const row = found.get(month);
    const filled = { ...zero };
    if (row) {
      for (const field of Object.keys(zero) as Array<keyof T>) {
        const value = row[field];
        if (typeof value === "number") filled[field] = value as T[keyof T];
      }
    }
    return { month, ...filled };
  });
}
