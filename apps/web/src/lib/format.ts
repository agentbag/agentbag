const dateTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
})
const day = new Intl.DateTimeFormat("en", { dateStyle: "medium" })

// Call these only for data the browser loaded itself: the server's time zone is
// not the reader's.
export const formatDateTime = (date: Date) => dateTime.format(date)
export const formatDay = (date: Date) => day.format(date)

const SYSTEMS: Record<string, string> = {
  darwin: "macOS",
  linux: "Linux",
  win32: "Windows",
}

/** The command line tool sends the name its runtime uses for the system. */
export const formatSystem = (os: string) => SYSTEMS[os] ?? os
