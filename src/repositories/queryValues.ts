export function toNumber(value: number | null | undefined): number {
  return Number(value ?? 0);
}
