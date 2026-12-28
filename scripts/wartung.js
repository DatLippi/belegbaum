'use strict';

// Former name of scripts/maintenance.js; cron jobs and servers with an older deploy/belegbaum-host still call it.
require('./maintenance').run();
