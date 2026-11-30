// Formats a date as YYYY-MM-DD in the user's local time zone, which is how
// due dates are stored and compared.
export function toLocalDateString(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}
