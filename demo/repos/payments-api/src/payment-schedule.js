import { addDays, formatIsoDate } from "@br-demo/date-utils";

export function paymentSchedule(authorizedAt, captureWindowDays) {
  return {
    authorizedOn: formatIsoDate(authorizedAt),
    captureBy: formatIsoDate(addDays(authorizedAt, captureWindowDays)),
  };
}
