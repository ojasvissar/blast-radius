import { formatDateRange, formatIsoDate } from "@br-demo/date-utils";

export function buildInvoice({ issuedAt, start, end }) {
  return {
    issuedOn: formatIsoDate(issuedAt),
    servicePeriod: formatDateRange(start, end, " - "),
  };
}
