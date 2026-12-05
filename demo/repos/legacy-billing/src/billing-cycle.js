import { addDays, formatIsoDate } from "@br-demo/date-utils";

export function billingCycle(openedAt, cycleDays) {
  return {
    openedOn: formatIsoDate(openedAt),
    closesOn: formatIsoDate(addDays(openedAt, cycleDays)),
  };
}
