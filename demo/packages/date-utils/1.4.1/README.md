# @br-demo/date-utils 1.4.1

This is the simulated compromised version. It keeps the `1.4.0` API, including the optional string separator. The only advisory indicator is the inert `DEMO_ADVISORY_MARKER` export. There is no malicious behavior or install script.

`PACKAGE_STATUS` is `"compromised-demo-marker"`. `formatIsoDate(date)` formats a date as
`YYYY-MM-DD` in UTC, and `addDays(date, days)` returns a new date shifted by
UTC days. The date helpers accept a Date, ISO date string, or timestamp.
