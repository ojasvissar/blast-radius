export const PACKAGE_STATUS = "compromised-demo-marker";
export const DEMO_ADVISORY_MARKER = "BR_DEMO_COMPROMISED_VERSION_1_4_1";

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

export function formatDateRange(start, end, separator = " to ") {
  return `${formatIsoDate(start)}${separator}${formatIsoDate(end)}`;
}
