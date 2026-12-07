// Office hours (teddyOffice.workingHours). Outside them the office goes dark and only night-shift bears stay.

export interface WorkingHours {
  /** 0 = Sunday ... 6 = Saturday. */
  days: number[];
  /** Minutes after midnight. */
  start: number;
  end: number;
}

export const DEFAULT_HOURS: Readonly<WorkingHours> = Object.freeze({ days: [1, 2, 3, 4, 5], start: 9 * 60, end: 17 * 60 });

export type HoursLike = Pick<WorkingHours, 'days' | 'start' | 'end'>;

/** Minutes after local midnight. */
export function minutesOf(moment: Date): number {
  return moment.getHours() * 60 + moment.getMinutes();
}

export function isWorkingDay(moment: Date, hours: HoursLike): boolean {
  return hours.days.includes(moment.getDay());
}

/** Inside your working hours (the office's "open" time). */
export function isOpenAt(moment: Date, hours: HoursLike): boolean {
  const m = minutesOf(moment);
  return isWorkingDay(moment, hours) && m >= hours.start && m < hours.end;
}

/** "HH:MM" (24-hour) to minutes after midnight; 24:00 is allowed as the end of the day. */
function minutes(value: unknown): number | null {
  const m = typeof value === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(value.trim()) : null;
  if (!m) {
    return null;
  }
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 24 || (h === 24 && min > 0)) {
    return null;
  }
  return h * 60 + min;
}

/**
 * Reads teddyOffice.workingHours: { days: [1..5], start: "09:00", end: "17:00" }. Anything missing or invalid
 * falls back to Monday to Friday, 9:00 to 17:00. An empty days list means the office never opens.
 */
export function parseHours(raw: unknown): WorkingHours {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const days = Array.isArray(r.days)
    ? [...new Set(r.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [...DEFAULT_HOURS.days];
  const start = minutes(r.start) ?? DEFAULT_HOURS.start;
  const end = minutes(r.end) ?? DEFAULT_HOURS.end;
  return end > start ? { days, start, end } : { days, start: DEFAULT_HOURS.start, end: DEFAULT_HOURS.end };
}
