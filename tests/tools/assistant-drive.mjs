// Drives the ✦ Assistant end to end in a real Firefox, as a person would: makes a flow from a demo procedure, with
// no system addresses known, answering the assistant's questions, opening the pages it asks for and using "Use the
// current tab"; then checks every page it made was tested and the flow builder lists no problem or warning, and runs
// a case through the flow on another case, checking each value clipped and each box filled against the demo's data,
// then submits the form as the caseworker would, clips its reference and checks the email holds it.
// It also records what the build cost (<procedure>.metrics.json): the assistant's requests and tokens, its tool calls
// by name, what the person was asked, and the time taken; tests/tools/assistant-drive-compare.mjs compares two sets.
// And the conversation as the model had it (<procedure>.trace.json), to read a run back.
// Real AI throughout: the assistant uses the remote AI tools/try-local.sh sets up (tools/try-local-ai.mjs), and a
// model plays the caseworker, from the scenario's facts (tests/tools/assistant-drive/scenarios/<procedure>.json).
// Not a CI test: the answers vary from run to run. It never sends anything but the demo's fictional records.
//
//   pnpm drive:assistant [procedure…] [--watch] [--pace ms] [--no-case] [--headful] [--keep] [--out dir] [--port n] [--runs n]
//
//   procedure   rent-support-review, change-of-circumstances (both when none is named), or arrears-recovery:
//               several cases, one route at a time (runRoutes(): docs/plans/per-case-grounding.md, *The drive*)
//   --watch     Firefox's own sidebar (as when opened from its sidebar menu), a pause between actions, and Firefox
//               left open at the end (closing it, or Ctrl+C, finishes): to see it work, hands off
//   --pace ms   the pause between actions (0; 1500 with --watch)
//   --no-case   make the flow only, without running a case through it
//   --port n    the driver's own port, which the sidebar polls (8799): another for a second run at the same time
//   --headful   Firefox's window shown (without --watch it runs headless, as the Firefox suites do: headless
//               Firefox still has WebGPU for the on-device privacy model)
//   --keep      keep the Firefox profile and the copy of the extension (their folder is printed)
//   --out dir   where the report goes (a new folder in the system's temporary folder otherwise)
//   --runs n    run each procedure n times, one after another, into <dir>/run-1/, run-2/…
//
// Needs: a provider's key in the environment or .env.eval (as for pnpm eval:assistant), Firefox, and the demo
// server's port 8787 free or already serving the demo (it is started, with the model mirror, when it isn't).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS, complete, evalModel } from './eval-model.mjs';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { compileFlow, routesOfFlow, validateFlow } from '../../extension/lib/flows.js';
import { openStep } from '../../extension/lib/journey.js';
import { norm, typeOf } from '../../extension/lib/fields.js';
import { buildData } from '../../tools/build-demo-systems.mjs';
import { metricsOf } from './assistant-drive/metrics.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const here = path.join(root, 'tests/tools/assistant-drive');
const DEMO = 'http://localhost:8787/demo/';
const ALL = ['rent-support-review', 'change-of-circumstances'];

// ------------------------------------------------------------------ arguments

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const value = (name, d) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : d; };
const opts = {
  watch: flag('--watch'),
  headless: !flag('--watch') && !flag('--headful'),
  keep: flag('--keep'),
  noCase: flag('--no-case'),
  pace: Number(value('--pace', flag('--watch') ? 1500 : 0)),
  out: value('--out', fs.mkdtempSync(path.join(os.tmpdir(), 'power-loader-drive-'))),
  runs: argv.includes('--runs') ? Number(value('--runs')) : 0,
  port: Number(value('--port', 8799)),
};
const CTL_PORT = opts.port; // the bridge's copy is given it (makeCopy)
if (argv.includes('--runs') && !(Number.isInteger(opts.runs) && opts.runs >= 1)) { console.error('--runs takes a whole number, 1 or more'); process.exit(2); }
if (opts.watch && opts.runs > 1) { console.error('--watch and --runs more than 1 don’t go together'); process.exit(2); }
const named = argv.filter((a, i) => !a.startsWith('--') && !['--pace', '--out', '--runs', '--port'].includes(argv[i - 1]));
const procedures = named.length ? named : ALL;
for (const p of procedures) if (!fs.existsSync(path.join(here, 'scenarios', `${p}.json`))) { console.error(`No scenario for ${p}: tests/tools/assistant-drive/scenarios/${p}.json`); process.exit(2); }

// The same provider tools/try-local-ai.mjs gives the assistant, unless EVAL_PROVIDER says otherwise.
const has = (k) => typeof process.env[k] === 'string' && process.env[k].trim() !== '';
if (!has('EVAL_PROVIDER')) {
  const first = has('POWERLOADER_AI_PROVIDER') ? process.env.POWERLOADER_AI_PROVIDER : ['anthropic', 'openrouter', 'openai'].find((p) => has(PROVIDERS[p].key));
  if (first) process.env.EVAL_PROVIDER = first;
}
const m = evalModel(process.env);
if (m.problem) { console.error(`The caseworker's model: ${m.problem}`); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pace = () => sleep(opts.pace);
const say = (s) => console.log(s);

// ------------------------------------------------------------------ the control server the sidebar's bridge polls

const queue = [];
let waiter = null;
const pending = new Map();
let lastId = 0;
const consoleLines = [];
const body = async (req) => { let s = ''; for await (const c of req) s += c; return s; };
const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/next') {
    if (queue.length) return res.end(JSON.stringify(queue.shift()));
    const t = setTimeout(() => { waiter = null; res.end('null'); }, 20000);
    waiter = (c) => { clearTimeout(t); waiter = null; res.end(JSON.stringify(c)); };
    return undefined;
  }
  if (req.url === '/result') { const r = JSON.parse(await body(req)); pending.get(r.id)?.(r); pending.delete(r.id); return res.end('ok'); }
  if (req.url === '/log') { consoleLines.push(await body(req)); return res.end('ok'); }
  return res.writeHead(404).end();
});
await new Promise((resolve, reject) => server.once('error', reject).listen(CTL_PORT, '127.0.0.1', resolve)).catch((e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${CTL_PORT} is in use: another driver is running? Wait for it, or give this one another with --port.`);
  process.exit(2);
});

/** One command to the sidebar; resolves with its result, or throws its error. */
function cmd(c, timeout = 60000) {
  const id = ++lastId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`the sidebar didn't answer ${c.op}`)); }, timeout);
    pending.set(id, (r) => { clearTimeout(timer); if (r.error) reject(new Error(r.error)); else resolve(r.result); });
    const full = { ...c, id };
    if (waiter) waiter(full); else queue.push(full);
  });
}

// ------------------------------------------------------------------ the demo server, the copy of the extension, Firefox

const serving = async () => fetch(DEMO).then((r) => r.ok, () => false);
let demoServer = null;
async function startDemo() {
  if (!fs.existsSync(path.join(root, 'demo/cm'))) {
    say('Building the demo systems (tools/build-demo-systems.mjs)…');
    spawnSync(process.execPath, ['tools/build-demo-systems.mjs'], { cwd: root, stdio: 'inherit' });
  }
  if (await serving()) {
    // Another checkout's server (another worktree, another run) serves its own demo: never test against that.
    const same = async (file) => (await fetch(`${DEMO}${file}`).then((r) => r.text(), () => '')) === fs.readFileSync(path.join(root, 'demo', file), 'utf8');
    if (!(await same('assets/casework.js')) || !(await same('library/library.json'))) {
      throw new Error('Port 8787 serves a different copy of the demo (another checkout?): wait until it stops, then run this again');
    }
    say('Using the demo already served on http://localhost:8787');
    return;
  }
  demoServer = spawn(process.execPath, ['tools/serve-demo.mjs'], {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, POWERLOADER_MODEL_CACHE: process.env.POWERLOADER_MODEL_CACHE || path.join(os.homedir(), '.cache/power-loader/models') },
  });
  for (let i = 0; i < 100 && !(await serving()); i++) await sleep(100);
  if (!(await serving())) throw new Error('The demo server didn’t start on port 8787');
}

// The background tools/try-local.sh gives its copy (the remote AI, the model mirror, the demo library), then the
// person's tab on the demo and the sidebar: a background tab beside it, or with --watch Firefox's own sidebar.
function backgroundScript(watch) {
  const sh = fs.readFileSync(path.join(root, 'tools/try-local.sh'), 'utf8');
  const m2 = sh.match(/^cat > "\$dev\/try-local\.js" <<'JS'\n([\s\S]*?)\nJS$/m);
  if (!m2) throw new Error('tools/try-local.sh no longer writes try-local.js as this script expects');
  return `${m2[1]}
if (!(await browser.storage.session.get('driveTabs')).driveTabs) {
  await browser.storage.session.set({ driveTabs: true });
  const [first, ...rest] = await browser.tabs.query({});
  await browser.tabs.update(first.id, { url: ${JSON.stringify(DEMO)}, active: true });
  if (rest.length) await browser.tabs.remove(rest.map((t) => t.id));
  // With --watch the sidebar is Firefox's own, opened as the extension is installed (open_at_install).
  if (${watch}) await browser.windows.update(first.windowId, { state: 'maximized' });
  else {
    const panel = browser.runtime.getURL(\`sidebar/sidebar.html?window=\${first.windowId}\`);
    await browser.tabs.create({ url: panel, active: false, windowId: first.windowId });
  }
}
`;
}

function makeCopy(dir) {
  const dev = path.join(dir, 'extension');
  fs.cpSync(path.join(root, 'extension'), dev, { recursive: true });
  const aiFile = path.join(dev, 'try-local.ai.json');
  const out = spawnSync(process.execPath, ['tools/try-local-ai.mjs', aiFile], { cwd: root, encoding: 'utf8', env: process.env });
  say(`  ${out.stdout.trim()}`);
  if (!fs.existsSync(aiFile)) throw new Error('No remote AI for the assistant: set a provider’s key (see tools/try-local-ai.mjs)');
  const ai = JSON.parse(fs.readFileSync(aiFile, 'utf8'));
  fs.writeFileSync(path.join(dev, 'try-local.js'), backgroundScript(opts.watch));
  fs.writeFileSync(path.join(dev, 'sidebar/drive-bridge.js'), fs.readFileSync(path.join(here, 'bridge.js'), 'utf8').replace("'http://127.0.0.1:8799'", `'http://127.0.0.1:${CTL_PORT}'`));
  const html = path.join(dev, 'sidebar/sidebar.html');
  fs.writeFileSync(html, fs.readFileSync(html, 'utf8').replace('</body>', '<script type="module" src="drive-bridge.js"></script></body>'));
  // The sidebar in a window of its own works on the browser window it is given, as the real sidebar does on its own.
  const sb = path.join(dev, 'sidebar/sidebar.js');
  const was = 'ui.windowId = (await browser.windows.getCurrent()).id;';
  const src = fs.readFileSync(sb, 'utf8');
  if (!src.includes(was)) throw new Error(`extension/sidebar/sidebar.js no longer has “${was}”: update tests/tools/assistant-drive.mjs`);
  fs.writeFileSync(sb, src.replace(was, "ui.windowId = Number(new URLSearchParams(location.search).get('window')) || (await browser.windows.getCurrent()).id;"));
  // The assistant's session where the bridge reads what it cost (the metrics op).
  const as = path.join(dev, 'sidebar/assistant.js');
  const kept = 'asUi.session = session;';
  const asSrc = fs.readFileSync(as, 'utf8');
  if (!asSrc.includes(kept)) throw new Error(`extension/sidebar/assistant.js no longer has “${kept}”: update tests/tools/assistant-drive.mjs`);
  fs.writeFileSync(as, asSrc.replace(kept, `${kept} globalThis.driveSession = session;`));
  const manifest = JSON.parse(fs.readFileSync(path.join(dev, 'manifest.json'), 'utf8'));
  manifest.background.scripts = ['try-local.js'];
  // Watched, the sidebar is the real one, as when the person opens it from Firefox's sidebar menu.
  if (opts.watch) manifest.sidebar_action.open_at_install = true;
  manifest.host_permissions = [...(manifest.host_permissions || []), 'http://localhost/*', 'http://127.0.0.1/*', ai.origin];
  fs.writeFileSync(path.join(dev, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dev;
}

function startFirefox(dir, dev) {
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  const ff = spawn(process.execPath, [path.join(root, 'node_modules/web-ext/bin/web-ext.js'), 'run', '--source-dir', dev, '--firefox-profile', profile,
    '--profile-create-if-missing', '--keep-profile-changes', '--no-input', '--no-reload', '--pref', 'dom.webgpu.enabled=true', ...(opts.headless ? ['--arg=-headless'] : [])], {
    cwd: root, detached: true, stdio: ['ignore', 'ignore', 'pipe'], env: process.env,
  });
  let err = '';
  ff.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  return { ff, profile, stderr: () => err };
}

function stopFirefox({ ff, profile }) {
  try { process.kill(-ff.pid, 'SIGTERM'); } catch { /* gone */ }
  // web-ext can leave Firefox behind: anything still running on this profile.
  const left = spawnSync('pgrep', ['-f', '--', `-profile ${profile}`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  for (const pid of left) { try { process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ } }
}

// ------------------------------------------------------------------ the caseworker the model plays

const pageList = (s) => s.pages.map((p) => `- ${p.url}: ${p.about}`).join('\n');
const systemPrompt = (s) => `You are a caseworker building a Power Loader flow from your team's procedure "${s.procedure}" with its assistant, in the browser. You answer the assistant as the person sitting at the computer would: briefly, from what you know, never inventing what you don't.

What you know:
${s.facts.map((f) => `- ${f}`).join('\n')}

Pages you can open in your tab (the address, and what it is):
${pageList(s)}

Reply with one JSON object and nothing else, one of:
{"open": "<an address from the list>"}   to open the page the assistant asks for
{"option": <the number of an option offered>}
{"answer": "<your words>"}
{"skip": true}   when nothing you can open or say fits`;

async function decide(s, look, kind, transcript) {
  const options = kind === 'question' ? look.pending.controls.filter((c) => /^as-option-\d+$/.test(c.key)).map((c) => c.text) : [];
  const ask = [
    `The conversation so far (the latest last):\n${look.log.join('\n---\n')}`,
    `Your tab shows: ${look.tab.title} <${look.tab.url}>`,
    kind === 'open' ? `The assistant asks you to open a page in your tab:\n${look.pending.text}\nReply {"open": …} with the page from your list that fits, or {"skip": true}.`
      : `The assistant asks:\n${look.pending.text}\n${options.length ? `Options:\n${options.map((o, i) => `${i}: ${o}`).join('\n')}\nReply {"option": n} or, when none fits, {"answer": …}.` : 'Reply {"answer": …}.'}`,
  ].join('\n\n');
  for (let attempt = 0; attempt < 2; attempt++) {
    const { text } = await complete(m, process.env, { system: systemPrompt(s), messages: [{ role: 'user', content: ask }], maxTokens: 600 });
    try {
      const d = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      if (d.open && !s.pages.some((p) => p.url === d.open)) throw new Error('not a listed page');
      if (Number.isInteger(d.option) && !options[d.option]) throw new Error('not an option');
      transcript.push({ asked: look.pending.text, decided: d });
      return d;
    } catch { /* asked again once */ }
  }
  transcript.push({ asked: look.pending.text, decided: { skip: true }, note: 'the caseworker’s model gave no usable answer' });
  return { skip: true };
}

// ------------------------------------------------------------------ one procedure: make the flow, check it, run a case

const look = (extra = {}) => cmd({ op: 'look', ...extra });

async function waitReady() {
  for (let i = 0; i < 60 && !consoleLines.some((l) => l.includes('bridge up')); i++) await sleep(1000);
  if (!consoleLines.some((l) => l.includes('bridge up'))) throw new Error('The sidebar didn’t start (no bridge)');
  // The on-device privacy model, ready before anything is sent.
  for (let i = 0; i < 120; i++) {
    if (/Ready ·/.test((await look({ app: true, max: 4000 })).app || '')) return;
    await sleep(5000);
  }
  throw new Error('The privacy model didn’t get ready');
}

// A page of the scenario: its address, or (with from) the page it is reached from by clicking its then.
const visit = async (s, url) => {
  const page = s.pages.find((p) => p.url === url);
  await cmd({ op: 'go', url: page?.from || url });
  for (const words of page?.then || []) await cmd({ op: 'pageclick', text: words }).catch(() => {});
};

// { converse: true }: the conversation only, already started (grounding a route from the Case tab).
async function build(s, report, { converse = false } = {}) {
  if (!converse) {
    await cmd({ op: 'click', key: 'mode-build' }); await sleep(800);
    await cmd({ op: 'click', text: 'Northshire Handbook' }); await sleep(800);
    await cmd({ op: 'click', key: `proc-open-library-${s.procedure}` }); await sleep(800);
    await pace();
    await cmd({ op: 'click', text: '✦ Make a flow from this procedure' });
  }
  const started = Date.now();
  let idle = 0;
  for (let turn = 0; turn < 400 && Date.now() - started < 60 * 60000; turn++) {
    const l = await look();
    // The person's part: from seeing what they are asked to having answered it, not the assistant's time.
    const asked = Date.now();
    const answered = () => { report.personMs += Date.now() - asked; };
    if (l.dialogs.length) {
      const d = l.dialogs.at(-1);
      // A note the assistant rewrites that an earlier conversation kept (an earlier case's route): kept.
      if (/^Keep the assistant’s note /.test(d.text)) {
        (report.keptNotes ||= []).push(`${d.text.split('\n')[0].replace(/^Keep the assistant’s note |\?$/g, '')}`);
        say(`  ▸ keeps the note ${d.text.split('\n')[0].replace(/^Keep the assistant’s note |\?$/g, '')}`);
        await pace();
        await cmd({ op: 'click', text: 'Keep the note', dialog: true });
        answered(); idle = 0; continue;
      }
      if (/Welcome to Power Loader/.test(d.text)) { say(`  the welcome again (the sidebar started ${consoleLines.filter((x) => x.includes('bridge up')).length} times)`); await welcomed(); continue; }
      if (!d.controls.some((c) => c.key === 'px-send')) { report.problems.push(`An unexpected dialog: ${d.text.slice(0, 300)}`); return; }
      const unredacted = d.controls.filter((c) => !c.key && c.text && !/redacted:|What the|Original|^Add$|Cancel|Copy what|Show the HTML/.test(c.text)).map((c) => c.text);
      report.previews.push({ what: d.text.split('\n')[1] || d.text.slice(0, 120), redacted: (d.text.match(/(\d+) values? redacted/) || [])[1] || '0', unredacted });
      report.asked.previews++;
      say(`  ▸ sends: ${(d.text.split('\n')[1] || '').slice(0, 90)}`);
      await pace();
      await cmd({ op: 'click', key: 'px-send', dialog: true });
      answered();
      idle = 0;
      await sleep(1500);
      continue;
    }
    if (l.pending) {
      idle = 0;
      const keys = l.pending.controls.map((c) => c.key);
      if (keys.includes('as-look-send')) {
        // A page the assistant would read, shown on the page (sidebar/look.js): let in from the card, or, when the
        // page changed after it was read, from the exact text (the dialog, next time round).
        const t = l.pending.text;
        const unredacted = l.pending.controls.filter((c) => c.key === 'as-look-plain-value').map((c) => c.text);
        report.previews.push({ what: 'What the assistant would read of the page in the tab (shown on the page)', redacted: (t.match(/(\d+) values? redacted/) || [])[1] || '0', unredacted });
        report.asked.previews++;
        say(`  ▸ lets in the page in the tab${unredacted.length ? `; sent as written: ${unredacted.join(', ')}` : ''}`);
        await pace();
        if (/changed after it was read|tab has moved on/.test(t)) { report.asked.previews--; report.previews.pop(); await cmd({ op: 'click', key: 'as-look-exact' }); } else await cmd({ op: 'click', key: 'as-look-send' });
        answered();
        await sleep(1500);
        continue;
      }
      if (keys.includes('as-open-done')) {
        // A system's first page: the person's tab, once it is open, also says where the system is.
        if (/This tells the assistant where .+ is/.test(l.pending.text)) report.asked.systems++;
        report.asked.opens++;
        const d = await decide(s, l, 'open', report.transcript);
        say(`  ? ${l.pending.text.split('\n')[1]?.slice(0, 100) || 'Open a page'}  → ${d.open ? `opens ${d.open}` : 'skips'}`);
        if (d.open) { await visit(s, d.open); await pace(); await cmd({ op: 'click', key: 'as-open-done' }); } else await cmd({ op: 'click', key: 'as-pending-skip' });
      } else {
        report.asked.questions++;
        const d = await decide(s, l, 'question', report.transcript);
        say(`  ? ${l.pending.text.split('\n')[1]?.slice(0, 100) || ''}  → ${JSON.stringify(d)}`);
        await pace();
        // The card's GOV.UK choices: an option, then Answer; or Something else, its box, then Answer (a question
        // without options is the box alone).
        if (Number.isInteger(d.option)) { await cmd({ op: 'click', key: `as-option-${d.option}` }); await cmd({ op: 'click', key: 'as-answer-send' }); } else if (d.answer) {
          if (keys.includes('as-option-other')) { await cmd({ op: 'click', key: 'as-option-other' }); await sleep(200); }
          await cmd({ op: 'type', key: keys.includes('as-answer') ? 'as-answer' : 'as-other', value: d.answer });
          await cmd({ op: 'click', key: 'as-answer-send' });
        } else await cmd({ op: 'click', key: 'as-pending-skip' });
      }
      answered();
      await sleep(1500);
      continue;
    }
    if (l.busy) { idle = 0; await sleep(2000); continue; }
    // Neither asking nor working, twice running: the assistant has finished.
    if (++idle >= 3) { report.summary = (await look({ last: 1 })).log.at(-1) || ''; return; }
    await sleep(2000);
  }
  report.problems.push('The assistant didn’t finish within an hour or 400 turns');
}

async function check(s, report) {
  const { flows = [] } = await cmd({ op: 'stored', keys: ['flows'] });
  const flow = flows.find((f) => f.procedure?.id === s.procedure);
  if (!flow) { report.problems.push('No flow was made'); return null; }
  const journey = new Set(flow.journey || flow.pages.map((p) => p.id));
  for (const p of flow.pages.filter((x) => journey.has(x.id) && ['input', 'output'].includes(x.role))) {
    const t = p.draft?.tested;
    const keys = p.draft?.profile?.fields ? Object.keys(p.draft.profile.fields) : (p.draft?.picks || []).filter((x) => x.key).map((x) => x.key);
    const state = !p.draft ? 'not made' : !t ? 'made, not tested' : t.ok ? 'tested OK' : `test failed (${Object.entries(t.fields || {}).filter(([, v]) => !v.ok).map(([k, v]) => `${k}: ${v.error}`).concat(t.leaks || []).join('; ')})`;
    // The template itself, for the .json report: the demo's records are fictional, and a failed one needs reading.
    report.pages.push({ id: p.id, role: p.role, name: p.name, state, values: keys.length, profile: p.draft?.profile || null });
    if (state !== 'tested OK') report.problems.push(`${p.role === 'output' ? 'Form' : 'Page'} “${p.name}”: ${state}`);
  }
  // The flow builder's checks, as the person sees them: a flow made from the procedure leaves none.
  for (const i of validateFlow(flow)) {
    report.checks.push(`${i.level === 'error' ? 'problem' : 'warning'} ${i.code}: ${i.text}`);
    report.problems.push(`Check: ${i.level === 'error' ? 'problem' : 'warning'}: ${i.text}`);
  }
  report.notes = (flow.procedure.notes || []).map((n) => n.text);
  report.unbound = Object.entries(flow.fields).filter(([, f]) => f.drafted && !f.manual && !f.bound).map(([k]) => k);
  return flow;
}

// What the case should give: the scenario's paths into the demo's own record of the case (tools/build-demo-systems.mjs).
function expected(s) {
  const c = s.case;
  if (!c.no || !c.expect) return {};
  const record = buildData().find((x) => x.no === c.no);
  if (!record) throw new Error(`The demo has no case ${c.no}`);
  return Object.fromEntries(Object.entries(c.expect).map(([key, at]) => [key, at.split('.').reduce((o, k) => o?.[k], record)]));
}
// A value as clipped or filled against the one wanted: the same as its field compares them, or, for words (an
// address the page writes on one line), the wanted words within it.
function same(def, got, want) {
  if (got == null || String(got).trim() === '') return false;
  if (norm(def, got) === norm(def, want)) return true;
  const squash = (v) => String(v).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return ['text', 'longtext'].includes(typeOf(def)) && squash(got).includes(squash(want));
}

async function runCase(s, flow, report) {
  const c = s.case;
  const want = expected(s);
  const seen = {};
  await cmd({ op: 'click', key: 'mode-casework' }); await sleep(800);
  await cmd({ op: 'go', url: c.start });
  await pace();
  await cmd({ op: 'click', key: `start-flow-${flow.id}` }); await sleep(1500);
  const l = await look();
  if (l.dialogs.some((d) => /Start case/.test(d.text))) await cmd({ op: 'click', text: 'Start case', dialog: true });
  await sleep(1000);
  // Clip the page in the tab, as the case's step for it, and check what the clip kept against the demo's data.
  const clipHere = async (url) => {
    await sleep(1200);
    await pace();
    const before = await look({ app: true });
    const offered = before.controls.find((x) => x.key === 'clip' && !x.disabled);
    if (!offered) { report.case.push({ url, ok: false, said: 'no Clip this page offered' }); report.problems.push(`Case: no clip offered on ${url}`); return; }
    // What the page's template reads, and what the clip kept: read from the case itself, as the clip may go to
    // a later step than the one showing (a page that two steps share).
    const full = new URL(url, DEMO).href;
    const page = flow.pages.find((p) => p.role === 'input' && (p.draft?.profile?.match || []).some((g) => new RegExp(`^${g.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(full)));
    const clipsNow = async () => ((await cmd({ op: 'stored', keys: ['case'] })).case?.clips || []);
    const had = (await clipsNow()).length;
    await cmd({ op: 'click', key: 'clip' });
    let clip = null;
    for (let t = 0; t < 30 && !clip; t++) { await sleep(500); const all = await clipsNow(); if (all.length > had) clip = all.at(-1); }
    if (clip) { await sleep(1500); clip = (await clipsNow()).at(-1); }
    const made = flow.pages.find((p) => clip?.profile?.id && p.draft?.profile?.id === clip.profile.id) || page;
    const reads = Object.keys(made?.draft?.profile?.fields || {});
    const values = clip?.values || {};
    const got = reads.filter((k) => values[k] != null && String(values[k]).trim() !== '');
    const ok = !!clip && reads.length > 0 && got.length === reads.length;
    const missing = reads.filter((k) => !got.includes(k));
    for (const k of got) seen[k] = values[k];
    const wrong = got.filter((k) => Object.hasOwn(want, k) && !same(flow.fields[k], values[k], want[k]));
    report.case.push({ url, ok: ok && !wrong.length, said: `${got.length} of ${reads.length} values${missing.length ? ` (missing ${missing.join(', ')})` : ''}${wrong.length ? `; wrong: ${wrong.join(', ')}` : ''}`, values: got.map((k) => `${k}: ${values[k]}`) });
    if (!ok) report.problems.push(`Case: ${url} clipped ${got.length} of ${reads.length} values${missing.length ? `, not ${missing.join(', ')}` : ''}`);
    for (const k of wrong) report.problems.push(`Case: ${url} clipped ${k} as “${values[k]}”, not “${want[k]}”`);
    say(`  ✂ ${url}: ${got.length} of ${reads.length} values${wrong.length ? `, ${wrong.length} wrong` : ''}`);
  };
  for (const url of c.clip) {
    await visit(s, url);
    await clipHere(url);
  }
  if (c.form) {
    await cmd({ op: 'go', url: c.form.from });
    await cmd({ op: 'pageclick', text: c.form.link });
    await sleep(1500);
    await pace();
    await cmd({ op: 'click', keyPrefix: 'fill-' });
    await sleep(2500);
    const d = (await look()).dialogs.at(-1);
    const n = Number((d?.text.match(/Fill (\d+) box/) || [])[1] || 0);
    if (n) { await pace(); await cmd({ op: 'click', text: `Fill ${n} box`, dialog: true }); await sleep(1500); }
    const filled = Number(((await look()).announce.match(/Filled (\d+) box/) || [])[1] || 0);
    const ok = filled >= (c.form.atLeast || 1);
    report.case.push({ url: c.form.link, ok, said: `filled ${filled} boxes${c.form.atLeast ? ` (at least ${c.form.atLeast} expected)` : ''}` });
    if (!ok) report.problems.push(`Case: the form filled ${filled} boxes, not at least ${c.form.atLeast || 1}`);
    say(`  ✎ ${c.form.link}: filled ${filled} boxes`);
    // Each box the scenario names, as the form now shows it, against the demo's value for the case.
    const boxes = await cmd({ op: 'formvalues' });
    for (const [label, key] of Object.entries(c.form.boxes || {})) {
      const box = boxes.find((b) => b.label === label);
      const value = box?.value ?? '';
      const right = !!box && same(flow.fields[key] || {}, value, Object.hasOwn(want, key) ? want[key] : seen[key]);
      report.case.push({ url: `${c.form.link}: ${label}`, ok: right, said: box ? `“${value}”${right ? '' : `, not “${want[key] ?? seen[key] ?? ''}”`}` : 'no such box on the form' });
      if (!right) report.problems.push(`Case: the form’s ${label} box ${!box ? 'isn’t on the form' : value ? `has “${value}”, not “${want[key] ?? seen[key]}”` : 'wasn’t filled'}`);
    }
  }
  // The caseworker submits the form, as they would, and copies its reference off the confirmation screen.
  if (c.submit) {
    await pace();
    await cmd({ op: 'pageclick', text: c.submit.button });
    await sleep(1500);
    const shown = await cmd({ op: 'pagetext' });
    const ref = (shown.text.match(new RegExp(c.submit.ref)) || [])[0];
    report.case.push({ url: c.submit.button, ok: !!ref, said: ref ? `submitted: the confirmation screen shows ${ref}` : `no reference on ${shown.url}` });
    if (!ref) report.problems.push(`Case: after ${c.submit.button}, ${shown.url} shows no reference`);
    else want[c.submit.into] = ref;
    say(`  ➤ ${c.submit.button}: ${ref || 'no reference'}`);
    await clipHere(shown.url.replace(DEMO, ''));
  }
  // The email: it opens in an email app only once every {name} in it is filled, and it has each expected value.
  if (c.email) {
    // The email the scenario means: the one that names every value it should have (a flow may have more than one).
    const emails = flow.pages.filter((p) => p.role === 'email');
    const page = emails.find((p) => c.email.has.every((k) => Object.values(p.email || {}).some((t) => String(t).includes(`{${k}}`)))) || emails[0];
    if (page) { await stepsAsText(); await cmd({ op: 'click', key: `step-go-${page.id}` }).catch(() => {}); await sleep(800); }
    const e = await cmd({ op: 'email' });
    if (!e) { report.case.push({ url: 'Email', ok: false, said: 'the email step isn’t shown' }); report.problems.push('Case: the email step isn’t shown'); }
    else {
      const q = new URLSearchParams((e.mailto || '').split('?')[1] || '');
      const words = `${q.get('subject') || ''}\n${q.get('body') || e.body}`;
      // Money as a person reads it (£1,833.36) is compared as a number.
      const plain = words.replace(/£|(?<=\d),(?=\d{3})/g, '');
      const lacking = c.email.has.filter((k) => !Object.hasOwn(want, k) || !plain.includes(flow.fields[k]?.type === 'money' ? Number(want[k]).toFixed(2) : String(want[k])));
      const ok = !!e.mailto && !lacking.length;
      report.case.push({ url: 'Email', ok, said: `${e.mailto ? 'opens in the email app' : `can’t open (${e.title || 'no link'})`}${lacking.length ? `; doesn’t have ${lacking.join(', ')}` : ''}`, values: [words.replace(/\s+/g, ' ').slice(0, 300)] });
      if (!e.mailto) report.problems.push(`Case: the email can’t open: ${e.title || 'no link'}`);
      for (const k of lacking) report.problems.push(`Case: the email doesn’t have ${flow.fields[k]?.label || k}${Object.hasOwn(want, k) ? ` (${want[k]})` : ''}`);
      say(`  ✉ email: ${ok ? 'OK' : 'not right'}`);
    }
  }
  // Every value the scenario expects was clipped somewhere.
  for (const k of Object.keys(want)) if (!Object.hasOwn(seen, k)) report.problems.push(`Case: no page clipped ${flow.fields[k]?.label || k}`);
}

// ------------------------------------------------------------------ what the build cost

const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }).stdout.trim();
const PROMPT_HASH = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'extension/prompts/assistant.md'))).digest('hex').slice(0, 12);
const COMMIT = `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', 'extension') ? '+changes' : ''}`;

// ------------------------------------------------------------------ several cases, one route at a time

// A scenario with cases (arrears-recovery.json; docs/plans/per-case-grounding.md, *The drive*): the flow made from the
// procedure with the assistant closed at once; each case started from its case page, its answers given in the
// case's values, and at the first step on a route not grounded, grounded with the assistant from the Case tab
// (do: "ground") or carried on alone (do: "alone"); then every case run again, with no AI: no step of a grounded
// case's route is left to do by hand, each page made on it clips on the case's own pages, and the case carried on
// alone still meets its stretch by hand.
const caseScenario = (s, c) => ({
  ...s,
  facts: [...s.facts, `Your case is ${c.no} (HSG/2026/${c.no}). Its answers at the procedure's decisions: ${Object.entries(c.answers).map(([id, a]) => `${questionOf(s, id)} ${a}`).join('; ')}.`],
  pages: c.pages,
});
let procedureDoc = null;
const questionOf = (s, id) => {
  procedureDoc ||= JSON.parse(fs.readFileSync(path.join(root, `demo/library/procedures/northshire-handbook/${s.procedure}.json`), 'utf8'));
  const find = (steps) => { for (const x of steps || []) { if (x.id === id) return x; for (const a of x.answers || []) { const f = find(a.steps); if (f) return f; } } return null; };
  return find(procedureDoc.steps)?.text || id;
};
const storedFlow = async (s) => ((await cmd({ op: 'stored', keys: ['flows'] })).flows || []).find((f) => f.procedure?.id === s.procedure) || null;
const fieldOf = (flow, step) => Object.keys(flow.fields).find((k) => flow.fields[k].procedure === step);
const routeKeyOf = (c) => Object.entries(c.answers).map(([id, a]) => `${id}=${a}`).join('>');

async function startCase(s, c, flow) {
  await cmd({ op: 'click', key: 'mode-casework' }); await sleep(800);
  await cmd({ op: 'go', url: `cm/case-${c.no}.html` });
  await pace();
  await cmd({ op: 'click', key: `start-flow-${flow.id}` }); await sleep(1500);
  if ((await look()).dialogs.some((d) => /Start case/.test(d.text))) await cmd({ op: 'click', text: 'Start case', dialog: true });
  await sleep(1000);
}
async function endCase() {
  if (!(await cmd({ op: 'stored', keys: ['case'] })).case) return;
  await cmd({ op: 'click', key: 'discard' }); await sleep(800);
  await cmd({ op: 'click', text: 'Discard case', dialog: true });
  for (let i = 0; i < 30 && (await cmd({ op: 'stored', keys: ['case'] })).case; i++) await sleep(500);
  await sleep(800);
}
// The case's open step, as the Case tab has it, from the flow as stored and the case.
async function openNow(flow) {
  const { case: c } = await cmd({ op: 'stored', keys: ['case'] });
  const steps = compileFlow(flow).files['steps.json'].steps;
  const lib = { steps, fields: flow.fields, profiles: [], forms: {} };
  return { c, step: c ? openStep(c, lib, {})?.step || null : null };
}
const urlMatches = (page, u) => [page?.draft?.profile?.match].flat().filter(Boolean).some((g) => new RegExp(`^${g.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(new URL(u, DEMO).href));

/**
 * Work the case on the Case tab, step by step, as the caseworker would: each decision answered where the step
 * asks it, from the case's answers; with clip, each page made clipped on the case's own page for it; any other
 * step marked done. Stops at "No automation for this case from here yet" unless alone (then carried on alone,
 * typing what the stretch would clip), or when every step is done. { byHand: step id met by hand, or null; clips }.
 */
async function walk(flow, c, { clip = false, alone = false } = {}) {
  const out = { byHand: null, clips: [], decided: [], steps: 0 };
  let opened = null;
  await stepsAsText();
  for (let i = 0; i < 90; i++) {
    const { step } = await openNow(flow);
    if (!step) return out;
    // The step opened from the list: choosing the open one again would close it.
    if (opened !== step.id) { await cmd({ op: 'click', key: `step-go-${step.id}` }); opened = step.id; }
    await sleep(500);
    const keys = new Set(((await look({ app: true })).controls || []).map((x) => x.key));
    // A decision the step waits on.
    const ask = [...keys].find((k) => k?.startsWith('step-answer-'));
    if (ask) {
      const field = Object.keys(flow.fields).find((k) => ask.startsWith(`step-answer-${k}-`));
      const want = c.answers[flow.fields[field]?.procedure];
      if (!want) throw new Error(`Case ${c.as} has no answer for ${field}`);
      await cmd({ op: 'click', key: `step-answer-${field}-${want}` }); await sleep(800);
      out.decided.push(`${flow.fields[field].procedure}=${want}`);
      continue;
    }
    // No automation from here: its Carry on alone (the notice itself isn't a control).
    if (keys.has('step-by-hand-go')) {
      out.byHand ||= step.id;
      if (!alone) return out;
      await cmd({ op: 'click', key: 'step-by-hand-go' }); await sleep(900);
      continue;
    }
    if (step.notVisited) out.byHand ||= step.id;
    for (const [k, v] of Object.entries(c.types || {})) {
      if (!keys.has(`step-var-${k}`)) continue;
      await cmd({ op: 'type', key: `step-var-${k}`, value: v }); await cmd({ op: 'click', key: `step-var-${k}-use` }); await sleep(700);
    }
    const page = step.role === 'input' && step.profileId ? flow.pages.find((p) => p.id === step.id) : null;
    const url = clip && page ? c.pages.map((x) => x.url).find((u) => urlMatches(page, u)) : null;
    if (url) {
      await cmd({ op: 'go', url }); await sleep(1500);
      const offered = (await look({ app: true })).controls.find((x) => x.key === 'clip' && !x.disabled);
      // A clip new to the case, or a new revision of one (the same template on the same page clipped again).
      const rev = (cl) => `${cl.id}:${cl.revision || 1}`;
      const had = new Set(((await cmd({ op: 'stored', keys: ['case'] })).case?.clips || []).map(rev));
      let got = null;
      if (offered) {
        await cmd({ op: 'click', key: 'clip' });
        for (let t = 0; t < 30 && !got; t++) { await sleep(500); got = ((await cmd({ op: 'stored', keys: ['case'] })).case?.clips || []).find((cl) => !had.has(rev(cl))) || null; }
      }
      const reads = Object.keys(page.draft.profile.fields || {});
      const n = reads.filter((k) => got?.values?.[k] != null && String(got.values[k]).trim() !== '').length;
      out.clips.push({ step: step.id, url, ok: !!got && n === reads.length, said: offered ? `${n} of ${reads.length} values` : 'no Clip this page', template: got?.profile?.id || null, revision: got?.revision || null });
      say(`  ✂ ${url}: ${offered ? `${n} of ${reads.length} values` : 'no clip offered'}`);
      if (got) {
        out.steps++;
        // The same step clipped again and again: it isn't the clip the step is done by.
        if (out.clips.filter((x) => x.step === step.id).length >= 3) throw new Error(`Case ${c.as}: ${step.id} isn’t done by its clip on ${url}: the clip used template ${got.profile?.id}, the step wants ${step.profileId}; the Case tab says ${((await look({ app: true })).app || '').split('\n').slice(0, 40).join(' | ').slice(0, 1200)}`);
        continue;
      }
    }
    if (!keys.has('step-done')) throw new Error(`Case ${c.as}: nothing to do at ${step.id} (${step.name}); the step says: ${((await look({ app: true })).app || '').split('\n').slice(-30).join(' | ').slice(0, 1500)}; controls ${[...keys].filter(Boolean).filter((k) => !k.startsWith('step-go-')).join(', ')}`);
    await cmd({ op: 'click', key: 'step-done' }); await sleep(700);
    out.steps++;
  }
  throw new Error(`Case ${c.as}: still not done after 90 steps`);
}

// The first-run welcome, over everything while it shows: Get started.
// The Case tab shows a case's steps visualised first; the driver opens them from the list, as Steps as text shows it.
async function stepsAsText() {
  const keys = ((await look({ app: true })).controls || []).map((x) => x.key);
  if (keys.includes('vw-case-tab-text') && !keys.some((k) => k?.startsWith('step-go-'))) { await cmd({ op: 'click', key: 'vw-case-tab-text' }); await sleep(500); }
}

async function welcomed() {
  const l = await look();
  if (!l.dialogs.some((d) => /Welcome to Power Loader/.test(d.text))) return;
  await cmd({ op: 'click', key: 'welcome-done' }).catch((e) => say(`  couldn’t close the welcome: ${e.message}`));
  await sleep(800);
}

async function runRoutes(s, report) {
  report.routes = [];
  await welcomed();
  // The flow, made from the procedure: the assistant it starts is closed at once, to ground from a case instead.
  await cmd({ op: 'click', key: 'mode-build' }); await sleep(800);
  await cmd({ op: 'click', text: 'Northshire Handbook' }); await sleep(800);
  await cmd({ op: 'click', key: `proc-open-library-${s.procedure}` }); await sleep(800);
  await cmd({ op: 'click', text: '✦ Make a flow from this procedure' });
  let flow = null;
  for (let i = 0; i < 60 && !(flow = await storedFlow(s)); i++) await sleep(500);
  for (let i = 0; i < 40 && !(await look()).pane; i++) await sleep(500);
  await sleep(1500);
  await cmd({ op: 'click', key: 'as-close' }).catch(() => {});
  await sleep(1000);
  flow = await storedFlow(s);
  if (!flow) { const l = await look({ app: true }); report.problems.push(`No flow was made: ${l.announce} · ${(l.app || '').slice(0, 600)}`); return; }
  say(`  flow made: ${routesOfFlow(flow).filter((r) => r.grounded).length} of ${routesOfFlow(flow).length} routes grounded`);

  for (const c of s.cases) {
    const row = { case: c.as, no: c.no, do: c.do, said: [] };
    report.routes.push(row);
    say(`\n  case ${c.as} (${c.no}), ${c.do === 'ground' ? 'grounds its route' : 'carried on alone'}`);
    flow = await storedFlow(s);
    await startCase(s, c, flow);
    const w = await walk(flow, c, { alone: c.do === 'alone' });
    row.said.push(`by hand from ${w.byHand || 'nowhere'} after ${w.steps} steps; answered ${w.decided.join(', ') || 'nothing'}`);
    say(`  ${row.said.at(-1)}; the case has ${JSON.stringify((await openNow(flow)).c?.manual || {})}`);
    if (!w.byHand) { report.problems.push(`Case ${c.as}: no step on a route not grounded`); await endCase(); continue; }
    if (c.do === 'ground') {
      if (!/No automation for this case from here yet/.test(await appText())) report.problems.push(`Case ${c.as}: no “No automation for this case from here yet” at ${w.byHand}`);
      await cmd({ op: 'click', key: 'step-ground' }); await sleep(1500);
      await welcomed();
      try { await cmd({ op: 'click', key: 'as-start' }); } catch (e) { throw new Error(`Case ${c.as}: no ✦ Start the assistant (${e.message}); the sidebar says: ${(await appText()).slice(0, 800)}`); }
      // The conversation's pane, open and started, before the person's part begins.
      for (let i = 0; i < 60 && !(await look()).pane; i++) await sleep(500);
      if (!(await look()).pane) { const l = await look({ app: true }); report.problems.push(`Case ${c.as}: the assistant didn’t open: ${l.announce} · ${(l.app || '').slice(0, 600)}`); say(`  the assistant didn’t open: ${l.announce}`); await endCase(); continue; }
      for (let i = 0; i < 60 && (await look()).busy && !(await look()).pending && !(await look()).dialogs.length && (await look()).logCount < 2; i++) await sleep(1000);
      const b0 = Date.now();
      const had = report.problems.length;
      await build(caseScenario(s, c), report, { converse: true });
      for (const x of report.problems.slice(had)) say(`  ✗ ${x.slice(0, 600)}`);
      if (!(await look()).logCount) say(`  the pane: ${(await appText()).slice(0, 900)}`);
      const last = (await look({ last: 3 })).log;
      row.lastWords = last.join(' | ').slice(0, 1500);
      say(`  the assistant’s last words: ${row.lastWords.slice(0, 400)}`);
      row.minutes = Math.round((Date.now() - b0) / 6000) / 10;
      // What this case's conversation cost (the report's What it cost is the last conversation's only).
      const mt = await cmd({ op: 'metrics' }).catch(() => null);
      if (mt) row.cost = { requests: mt.requests.length, input: mt.requests.reduce((n, r) => n + (r.input || 0), 0), output: mt.requests.reduce((n, r) => n + (r.output || 0), 0), calls: mt.calls.length };
      await cmd({ op: 'click', key: 'as-back-to-case' }).catch(() => report.problems.push(`Case ${c.as}: no Back to the case`));
      await sleep(2000);
      const after = await storedFlow(s);
      const route = routesOfFlow(after).find((r) => r.key === routeKeyOf(c));
      row.grounded = !!route?.grounded;
      row.routes = `${routesOfFlow(after).filter((r) => r.grounded).length} of ${routesOfFlow(after).length}`;
      if (!row.grounded) report.problems.push(`Case ${c.as}: its route isn’t grounded after the assistant (${route ? route.pages.filter((id) => { const p = after.pages.find((x) => x.id === id); return p && !pageMade(p); }).join(', ') : 'no such route'})`);
      say(`  route ${row.grounded ? 'grounded' : 'NOT grounded'}; ${row.routes} routes grounded`);
    } else {
      const { c: now } = await openNow(flow);
      row.typed = Object.fromEntries(Object.keys(c.types || {}).map((k) => [k, now?.manual?.[k] ?? null]));
      for (const [k, v] of Object.entries(c.types || {})) if (now?.manual?.[k] !== v) report.problems.push(`Case ${c.as}: ${k} wasn’t kept as typed`);
      row.said.push(`carried on alone to the end; ${(now?.log || []).some((e) => e.activity === 'by_hand') ? 'logged' : 'NOT logged'}`);
    }
    await endCase();
  }

  // Every case again, with no AI: the assistant never opens, and only clips and the Case tab run.
  flow = await storedFlow(s);
  report.flow = flow;
  report.reruns = [];
  for (const c of s.cases) {
    say(`\n  again, case ${c.as} (${c.no}), no AI`);
    await startCase(s, c, flow);
    const w = await walk(flow, c, { clip: true, alone: true });
    report.reruns.push({ case: c.as, no: c.no, byHand: w.byHand ? [w.byHand] : [], clips: w.clips });
    if (c.do === 'ground' && w.byHand) report.problems.push(`Again, case ${c.as}: by hand from ${w.byHand}`);
    if (c.do === 'alone' && !w.byHand) report.problems.push(`Again, case ${c.as}: no step by hand, though nobody grounded its route`);
    for (const x of w.clips.filter((y) => !y.ok)) report.problems.push(`Again, case ${c.as}: ${x.url} ${x.said}`);
    if ((await look()).pane) report.problems.push(`Again, case ${c.as}: the assistant was open during the run`);
    await endCase();
  }
}
const appText = async () => (await look({ app: true })).app || '';
const pageMade = (p) => (p.role === 'guide' ? !!p.url : ['input', 'output'].includes(p.role) ? !!p.draft?.tested?.ok : true);

function metricsLines(x) {
  const k = (n) => n.toLocaleString('en-GB');
  return [
    '## What it cost',
    `- Model requests: ${x.requests}${x.sessionMissing ? ' (the session’s metrics couldn’t be read)' : ''}`,
    `- Input tokens: ${k(x.tokens.input)} (cached ${k(x.tokens.cached)}, cache writes ${k(x.tokens.cacheWrite)}, uncached ${k(x.tokens.uncached)}); output ${k(x.tokens.output)}`,
    `- Context: largest ${k(x.tokens.largestContext)}, median ${k(x.tokens.medianContext)}`,
    `- Tool calls: ${x.calls.total}, ${x.calls.refused} refused; ${Object.entries(x.calls.byName).sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n} ${c}`).join(', ')}`,
    `- File tool calls by folder: ${Object.entries(x.calls.filesByFolder).map(([f, c]) => `${f} ${c}`).join(', ') || 'none'}`,
    `- The person: ${x.person.previews} previews, ${x.person.systems} systems asked, ${x.person.opens} pages to open, ${x.person.questions} questions`,
    `- Minutes: ${x.minutes} in all, ${x.buildMinutes} building, of which the assistant ${x.assistantMinutes}`,
    `- ${x.models.provider} · ${x.models.assistant} (caseworker ${x.models.caseworker}) · commit ${x.commit} · prompt ${x.prompt}`,
    '',
  ];
}

function write(report, dir) {
  const lines = [`# ${report.procedure}: ${report.problems.length ? 'PROBLEMS' : 'OK'}`, '', `${report.started} · ${report.minutes} minutes · assistant: ${report.ai} · caseworker: ${m.model}`, ''];
  if (report.problems.length) lines.push('## Problems', ...report.problems.map((p) => `- ${p}`), '');
  if (report.routes) {
    lines.push('## Cases, one route at a time', ...report.routes.map((r) => `- ${r.case} (${r.no}), ${r.do}: ${r.said.join('; ')}${r.do === 'ground' ? `; route ${r.grounded ? 'grounded' : 'NOT grounded'} (${r.routes} routes grounded, ${r.minutes} minutes${r.cost ? `; ${r.cost.requests} requests, ${r.cost.input.toLocaleString('en-GB')} input tokens, ${r.cost.calls} tool calls` : ''})` : ''}`), '');
    lines.push('## Again, with no AI', ...(report.reruns || []).map((r) => `- ${r.case} (${r.no}): ${r.byHand.length ? `${r.byHand.length} steps by hand` : 'no step by hand'}${r.clips.map((x) => `\n  ${x.ok ? '✓' : '✗'} ${x.step}${x.url ? ` on ${x.url}` : ''}: ${x.said}${x.revision > 1 ? ` (template ${x.template}, clipped again)` : ''}`).join('')}`), '');
    if (report.keptNotes?.length) lines.push('## Notes from an earlier case, rewritten and kept', ...report.keptNotes.map((n) => `- ${n}`), '');
  }
  if (report.pages.length) lines.push('## Pages', ...report.pages.map((p) => `- ${p.role} “${p.name}” (${p.values} values): ${p.state}`), '');
  if (report.case.length) lines.push('## Case', ...report.case.map((x) => `- ${x.ok ? '✓' : '✗'} ${x.url}: ${x.said}${x.values ? `\n  ${x.values.join(' · ')}` : ''}`), '');
  lines.push('## The flow builder’s checks', ...(report.checks.length ? report.checks.map((c) => `- ${c}`) : ['None: no problem and no warning.']), '');
  if (report.notes.length) lines.push('## Check these (the flow’s notes)', ...report.notes.map((n) => `- ${n}`), '');
  if (report.unbound.length) lines.push(`Values not found on a page: ${report.unbound.join(', ')}`, '');
  lines.push('## What the caseworker answered', ...report.transcript.map((t) => `- ${t.asked.replace(/\s+/g, ' ').slice(0, 300)}\n  → ${JSON.stringify(t.decided)}`), '');
  lines.push('## What was sent to the AI', ...report.previews.map((p) => `- ${p.what}: ${p.redacted} redacted${p.unredacted.length ? `; not redacted: ${p.unredacted.join(', ')}` : ''}`), '');
  if (report.metrics) lines.push(...metricsLines(report.metrics));
  if (report.summary) lines.push('## The assistant’s last words', report.summary, '');
  if (report.console.length) lines.push('## Sidebar errors', ...report.console.map((c) => `- ${c}`), '');
  const file = path.join(dir, `${report.procedure}.md`);
  fs.writeFileSync(file, lines.join('\n'));
  fs.writeFileSync(path.join(dir, `${report.procedure}.json`), JSON.stringify(report, null, 2));
  if (report.metrics) fs.writeFileSync(path.join(dir, `${report.procedure}.metrics.json`), JSON.stringify(report.metrics, null, 2));
  return file;
}

// ------------------------------------------------------------------ main

let current = null;
const cleanup = () => {
  if (current && !opts.keep) { stopFirefox(current.ff); fs.rmSync(current.dir, { recursive: true, force: true }); } else if (current) stopFirefox(current.ff);
  // The demo server this driver started, unless another driver is still using it: then it is left serving.
  const others = spawnSync('pgrep', ['-f', 'tests/tools/assistant-drive.mjs'], { encoding: 'utf8' }).stdout.split('\n').map(Number).filter((pid) => pid && pid !== process.pid && pid !== process.ppid);
  if (others.length) { demoServer?.unref(); if (demoServer) say('The demo server is left running: another driver is using it.'); } else demoServer?.kill();
  server.close();
};
process.on('SIGINT', () => { cleanup(); process.exit(130); });

// One run of one procedure into dir: its report, and what it cost.
async function runOne(id, dir, last) {
  const s = JSON.parse(fs.readFileSync(path.join(here, 'scenarios', `${id}.json`), 'utf8'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'power-loader-drive-ff-'));
  const dev = makeCopy(work);
  const ai = JSON.parse(fs.readFileSync(path.join(dev, 'try-local.ai.json'), 'utf8'));
  consoleLines.length = 0;
  current = { dir: work, ff: startFirefox(work, dev) };
  const report = {
    procedure: id, started: new Date().toISOString(), ai: ai.model, provider: new URL(ai.baseUrl).hostname,
    problems: [], pages: [], checks: [], case: [], notes: [], unbound: [], transcript: [], previews: [], console: [],
    asked: { previews: 0, systems: 0, opens: 0, questions: 0 }, personMs: 0, buildMinutes: 0,
  };
  const t0 = Date.now();
  let session;
  // What the conversation cost, read once the build ends, however it ends.
  let trace;
  const readSession = async () => {
    if (session === undefined) session = await cmd({ op: 'metrics' }).catch(() => null);
    if (trace === undefined) trace = await cmd({ op: 'trace' }).catch(() => null);
  };
  try {
    await waitReady();
    const b0 = Date.now();
    if (s.cases) {
      try { await runRoutes(s, report); } finally { report.buildMinutes = Math.round((Date.now() - b0) / 6000) / 10; }
      await readSession();
    } else {
      try { await build(s, report); } finally { report.buildMinutes = Math.round((Date.now() - b0) / 6000) / 10; }
      await readSession();
      const flow = await check(s, report);
      say(`  ${report.pages.filter((p) => p.state === 'tested OK').length} of ${report.pages.length} pages made and tested OK`);
      if (flow && !opts.noCase && s.case) await runCase(s, flow, report);
    }
  } catch (e) {
    report.problems.push(`Stopped: ${e.message}`);
    if (/didn’t start/.test(e.message)) report.problems.push(current.ff.stderr().slice(-1500));
    await readSession();
  }
  report.console = consoleLines.filter((l) => !l.includes('bridge up'));
  report.minutes = Math.round((Date.now() - t0) / 6000) / 10;
  report.metrics = metricsOf(report, session, { caseworker: m.model, commit: COMMIT, prompt: PROMPT_HASH });
  say(`  ${report.problems.length ? `✗ ${report.problems.length} problem(s)` : '✓ OK'}: ${write(report, dir)}`);
  // The conversation as the model had it, beside the report for reading a run back (never in the report itself).
  if (trace) fs.writeFileSync(path.join(dir, `${report.procedure}.trace.json`), JSON.stringify(trace, null, 2));
  say(`  ${report.metrics.requests} requests, ${report.metrics.tokens.input.toLocaleString('en-GB')} input tokens, ${report.metrics.calls.total} tool calls`);
  if (opts.watch && last) {
    say('\nFirefox stays open to look around. Close it, or press Ctrl+C, to finish.');
    // Over when web-ext ends, or when no Firefox runs on this profile any more (the window closed).
    const open = () => spawnSync('pgrep', ['-f', '--', `-profile ${current.ff.profile}`]).status === 0;
    while (current.ff.ff.exitCode === null && open()) await sleep(2000);
  }
  if (opts.keep) say(`  Kept: ${work}`);
  stopFirefox(current.ff);
  if (!opts.keep) fs.rmSync(work, { recursive: true, force: true });
  current = null;
  return report.problems.length === 0;
}

let failed = 0;
try {
  await startDemo();
  // With --runs, each run in a folder of its own: run-1, run-2…
  const runs = opts.runs ? Array.from({ length: opts.runs }, (_, i) => path.join(opts.out, `run-${i + 1}`)) : [opts.out];
  for (const [r, dir] of runs.entries()) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [i, id] of procedures.entries()) {
      say(`\n${id}${opts.runs ? `, run ${r + 1} of ${opts.runs}` : ''}`);
      if (!(await runOne(id, dir, r === runs.length - 1 && i === procedures.length - 1))) failed++;
    }
  }
} finally {
  cleanup();
}
say(`\nReports: ${opts.out}`);
process.exit(failed ? 1 : 0);
