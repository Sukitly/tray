const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function parseTimePart(
  hourRaw: string,
  minuteRaw: string,
  meridiemRaw?: string,
): { hour: number; minute: number } | null {
  let hour = Number.parseInt(hourRaw, 10);
  const minute = Number.parseInt(minuteRaw, 10);
  if (Number.isNaN(hour) || Number.isNaN(minute) || minute < 0 || minute > 59) {
    return null;
  }
  if (meridiemRaw) {
    const meridiem = meridiemRaw.toUpperCase();
    if (hour < 1 || hour > 12) {
      return null;
    }
    if (meridiem === "AM") {
      hour = hour === 12 ? 0 : hour;
    } else if (meridiem === "PM") {
      hour = hour === 12 ? 12 : hour + 12;
    } else {
      return null;
    }
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return { hour, minute };
}

/**
 * Parses Gmail print-view date strings into ISO-8601 strings.
 * Handles formats such as:
 * - "Tue, Jun 3, 2025 at 10:12 AM"
 * - "Jun 3, 2025, 08:12"
 * - "3 June 2025 at 14:05"
 * Returns "" when format is unrecognized so callers never fail the whole mail parse.
 */
export function parseGmailPrintDate(raw: string): string {
  const cleaned = raw
    .replace(/[\u00a0\u202f]/g, " ")
    .trim()
    .replace(/^[A-Za-z]+,\s*/, "")
    .replace(/(\d{4}),?\s+(?:at\s+)?/i, "$1 ")
    .replace(/\s+/g, " ");

  // Pattern 1: "Jun 3, 2025 10:12 AM" or "June 3, 2025 14:12"
  const mdy = cleaned.match(
    /^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i,
  );
  if (mdy) {
    const month = MONTHS[mdy[1]!.toLowerCase()];
    const day = Number.parseInt(mdy[2]!, 10);
    const year = Number.parseInt(mdy[3]!, 10);
    const time = parseTimePart(mdy[4]!, mdy[5]!, mdy[6]);
    if (month !== undefined && time && day >= 1 && day <= 31) {
      const date = new Date(year, month, day, time.hour, time.minute, 0, 0);
      if (
        date.getFullYear() === year &&
        date.getMonth() === month &&
        date.getDate() === day
      ) {
        return date.toISOString();
      }
    }
    return "";
  }

  // Pattern 2: "3 Jun 2025 10:12 AM" or "3 June 2025 14:12"
  const dmy = cleaned.match(
    /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})\s+(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i,
  );
  if (dmy) {
    const day = Number.parseInt(dmy[1]!, 10);
    const month = MONTHS[dmy[2]!.toLowerCase()];
    const year = Number.parseInt(dmy[3]!, 10);
    const time = parseTimePart(dmy[4]!, dmy[5]!, dmy[6]);
    if (month !== undefined && time && day >= 1 && day <= 31) {
      const date = new Date(year, month, day, time.hour, time.minute, 0, 0);
      if (
        date.getFullYear() === year &&
        date.getMonth() === month &&
        date.getDate() === day
      ) {
        return date.toISOString();
      }
    }
    return "";
  }

  const fallback = Date.parse(raw);
  if (!Number.isNaN(fallback)) {
    return new Date(fallback).toISOString();
  }
  return "";
}

const compactTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const compactMonthDayFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const compactFullDateFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});

const detailDateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/**
 * Formats an ISO timestamp for compact mail rows (e.g., "10:12", "Jun 3", "Jun 3, 2024").
 */
export function formatCompactMailTime(
  iso: string,
  now: Date = new Date(),
): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay =
    sameYear &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return compactTimeFormatter.format(date);
  }
  if (sameYear) {
    return compactMonthDayFormatter.format(date);
  }
  return compactFullDateFormatter.format(date);
}

export function formatDetailDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return detailDateTimeFormatter.format(date);
}
