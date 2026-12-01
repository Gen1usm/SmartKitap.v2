'use strict';
// Run locally and put the result only in Apps Script Script Properties.
process.stdout.write(require('node:crypto').randomBytes(32).toString('hex') + '\n');
