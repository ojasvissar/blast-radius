import { formatDateRange, formatIsoDate } from "@br-demo/date-utils";

export function reportMetadata({ generatedAt, start, end }) {
  return {
    generatedOn: formatIsoDate(generatedAt),
    interval: formatDateRange(start, end, { separator: " - " }),
  };
}
