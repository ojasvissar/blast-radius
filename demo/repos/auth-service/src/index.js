const { formatLegacy } = require("@br-demo/date-utils");

// Session expiry banner.
exports.expiryLabel = (d) => formatLegacy(d, "MM/DD/YYYY hh:mm");
