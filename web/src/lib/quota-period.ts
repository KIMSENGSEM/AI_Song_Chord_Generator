/** First instant of the next calendar month in UTC (quota periods are calendar months). */
export function nextPeriodEnd(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}
