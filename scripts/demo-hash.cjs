const bcrypt = require('../src/Bcrypt.gs');
const readline = require('readline');
const rl = readline.createInterface({input: process.stdin, output: process.stdout});
rl.question('Demo password (input will be visible): ', password => {
  if (!password || Buffer.byteLength(password, 'utf8') > 72) { console.error('Password must be 1–72 UTF-8 bytes'); process.exitCode=1; }
  else console.log(bcrypt.hashSync(password, 12));
  rl.close();
});
