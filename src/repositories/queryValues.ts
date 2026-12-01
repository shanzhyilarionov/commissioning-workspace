// SQL aggregates such as SUM return NULL over an empty set.
export function toNumber(value: number | null | undefined): number {
  return Number(value ?? 0);
}
