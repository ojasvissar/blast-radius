# @br-demo/date-utils 1.4.2

This is the fixed version. It removes `DEMO_ADVISORY_MARKER`. Pass an options object to `formatDateRange(start, end, { separator, includeUtcLabel })` instead of a separator string. The defaults are `" to "` and `false`, respectively.

`PACKAGE_STATUS` is `"fixed"`. `formatIsoDate(date)` formats a date as
`YYYY-MM-DD` in UTC, and `addDays(date, days)` returns a new date shifted by
UTC days. The date helpers accept a Date, ISO date string, or timestamp.
