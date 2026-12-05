const { format } = require("@br-demo/date-utils");

exports.receiptDate = (d) => format(d, "yyyy-MM-dd");
