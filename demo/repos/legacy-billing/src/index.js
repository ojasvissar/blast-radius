const { format } = require("@br-demo/date-utils");

// Frozen: quarter-end close in progress. Changes need finance sign-off.
exports.invoiceDate = (d) => format(d, "yyyy-MM-dd");
