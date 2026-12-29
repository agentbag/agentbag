const day = new Intl.DateTimeFormat("en", {
  dateStyle: "long",
  timeZone: "UTC",
})

/** The same day on the server and in every browser: "December 28, 2026". */
export const formatUtcDay = (date: Date | string) => day.format(new Date(date))
