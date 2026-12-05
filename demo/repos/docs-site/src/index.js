const { format } = require("@br-demo/date-utils");

exports.lastUpdated = (d) => format(d, "MMM d, yyyy");
