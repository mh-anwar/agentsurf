// How many people use agentsurf: node scripts/installs.mjs   (needs a wrangler login for the account that runs the website)
// What is counted and what is not: docs/TELEMETRY.md. A home folder counts as one install, so a container that starts
// empty every day is a new one each time.
import { execFileSync } from 'node:child_process';

const ask = (sql) => JSON.parse(execFileSync('npx', ['-y', 'wrangler', 'd1', 'execute', 'agentsurf-counts', '--remote', '--json', '--config', 'site/wrangler.jsonc', '--command', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))[0].results;
const show = (title, rows) => {
  console.log('\n' + title);
  if (rows.length) console.table(rows);
  else console.log('nothing yet');
};
// one message a day per install, so a day's messages are its active installs; `week` and `month` mark the first of each
show('By day', ask("SELECT day, sum(n) AS active, sum(n * (kind = 'install')) AS new FROM pings GROUP BY day ORDER BY day DESC LIMIT 14"));
show('By week (from Monday)', ask("SELECT date(day, 'weekday 0', '-6 days') AS week, sum(n * week) AS active, sum(n * (kind = 'install')) AS new, sum(n * week * (kind = 'active' AND age >= 1)) AS came_back FROM pings GROUP BY 1 ORDER BY 1 DESC LIMIT 12"));
show('By month', ask("SELECT substr(day, 1, 7) AS month, sum(n * month) AS active, sum(n * (kind = 'install')) AS new FROM pings GROUP BY 1 ORDER BY 1 DESC LIMIT 12"));
show('Versions, last 7 days', ask("SELECT version, via, sum(n * week) AS active FROM pings WHERE day > date('now', '-7 days') GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20"));
show('Systems, last 7 days', ask("SELECT os, node, sum(n * week) AS active FROM pings WHERE day > date('now', '-7 days') GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20"));
