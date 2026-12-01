const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Formats a date as YYYY-MM-DD in the user's local time zone, which is how
// due dates are stored and compared.
export function toLocalDateString(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

// Date-only values are read as local midnight so they do not shift by a day
// in time zones behind UTC.
export function parseDisplayDate(value: string): Date {
  return DATE_ONLY_PATTERN.test(value)
    ? new Date(`${value}T00:00:00`)
    : new Date(value);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) {
    return "-";
  }

  const date = parseDisplayDate(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-CA");
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

// "status_changed" -> "Status Changed"
export function toTitleCaseLabel(value: string): string {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

// "for_review" -> "For review"
export function toSentenceCaseLabel(value: string): string {
  return value
    .replace(/_/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}

// Whole-number percentage of a total, or 0 when the total is 0.
export function percentOf(part: number, total: number): number {
  return total === 0 ? 0 : Math.round((part / total) * 100);
}
