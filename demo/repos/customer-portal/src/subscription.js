import { formatDateRange, formatIsoDate } from "@br-demo/date-utils";

export function subscriptionSummary({ renewal, start, end }) {
  return {
    renewsOn: formatIsoDate(renewal),
    billingPeriod: formatDateRange(start, end, " - "),
  };
}
