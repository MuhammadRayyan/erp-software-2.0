/** Words and rows the cash flow forecast shares between the screen, the PDF and the CSV. Pure. */
export const FORECAST_WORDS = {
  next: (days: number) => `Next ${days} days`,
  moneyInAndOut: "Money in and out",
  nothingOverdue: "Nothing overdue",
  nothingOpen: "No open invoices yet",
};

/** The days something moves, and the last one: on the others the cash stays as it was. */
export const forecastDaysToShow = <Day extends { inflowsMinor: number; outflowsMinor: number }>(days: readonly Day[]) =>
  days.filter((day, index) => day.inflowsMinor || day.outflowsMinor || index === days.length - 1);
