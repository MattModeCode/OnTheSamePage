'use strict';

// Only https links on the Brightspace hosts may be opened from a notice.
function isAvenueUrl(value, hosts) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && hosts.includes(url.hostname);
  } catch { return false; }
}

module.exports = { isAvenueUrl };
