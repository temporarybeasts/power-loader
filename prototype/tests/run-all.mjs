// Runs every prototype check in jsdom and fails if any script throws, reports page errors or prints FAIL.
// The checks spend most of their time waiting, not computing, so they run side by side; results print in order.
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { limit } from '../../tests/tools/test-time.mjs';
const run = promisify(execFile);
const dir = new URL('.', import.meta.url).pathname;
const files = readdirSync(dir).filter(f => f.endsWith('.mjs') && f !== 'run-all.mjs').sort();
const outputs = await Promise.all(files.map(async (f) => {
  try {
    const { stdout, stderr } = await run(process.execPath, [dir + f], { encoding: 'utf8', timeout: limit(120000), maxBuffer: 64 * 1024 * 1024 });
    process.stderr.write(stderr);
    return stdout;
  } catch (e) { return (e.stdout || '') + (e.stderr || '') + '\nThrew'; }
}));
let failed = 0;
files.forEach((f, i) => {
  const out = outputs[i];
  const bad = /Threw|^FAIL|ERRORS2?: \[/m.test(out) || !/ERRORS: none/.test(out);
  if (bad) failed++;
  console.log(`${bad ? 'FAIL' : 'ok  '} ${f}`);
  if (bad) console.log(out.split('\n').filter(l => /FAIL|Error|ERRORS/.test(l)).slice(0, 5).join('\n'));
});
process.exit(failed ? 1 : 0);
