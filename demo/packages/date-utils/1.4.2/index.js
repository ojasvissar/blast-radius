export const PACKAGE_STATUS = "fixed";

function asDate(value) {
  const date = new Date(value);
  if (!(value instanceof Date || typeof value === "string" || typeof value === "number") ||
      Number.isNaN(date.getTime())) {
    throw new TypeError("Expected a valid date");
  }
  return date;
}

export function formatIsoDate(date) {
  return asDate(date).toISOString().split("T")[0];
}

export function addDays(date, days) {
  const result = asDate(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export function formatDateRange(start, end, options = {}) {
  if (typeof options === "string") {
    throw new TypeError("formatDateRange expects an options object as its 3rd argument, e.g. { separator: ' - ' }");
  }
  const { separator = " to ", includeUtcLabel = false } = options;
  return `${formatIsoDate(start)}${separator}${formatIsoDate(end)}${includeUtcLabel ? " UTC" : ""}`;
}
