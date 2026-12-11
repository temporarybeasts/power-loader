// A case on a route no case has taken yet (docs/plans/per-case-grounding.md), in jsdom: the demo's Rent arrears
// recovery, grounded on its deepest route, run on a case with no Universal Credit. From the first step of that
// route the Case tab says there is no automation for this case yet, offers ✦ Ground this route with this case
// first and Carry on alone, and each step of it has the procedure's words and boxes for what it would clip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { registerStorageWriter } from '../../extension/lib/storage.js';
import { demoLibrary } from './helpers/library.js';
import { draftFromProcedure, flattenSteps } from '../../extension/lib/procedures.js';
import { routesOfFlow } from '../../extension/lib/flows.js';
import { canonical } from '../../extension/lib/hash.js';
import { markStep, stepNeeded, stepStatus } from '../../extension/lib/journey.js';
import { setManual } from '../../extension/lib/case.js';

const lib = demoLibrary();
const B = 'http://localhost:8787/demo/';
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const dom = new JSDOM(read('extension/sidebar/sidebar.html'), { url: 'https://extension.invalid/sidebar/sidebar.html', pretendToBeVisual: true });
const { window } = dom;
const doc = window.document;
Object.assign(globalThis, { window, document: doc, DOMParser: window.DOMParser, Node: window.Node });
globalThis.CSS = window.CSS?.escape ? window.CSS : { escape: (s) => String(s).replace(/[^\w-]/g, (ch) => `\\${ch}`) };
const events = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, removeListener() {} });
const changed = events();
const E = globalThis.PowerLoaderExtract;
const pageDoc = (url) => new JSDOM(read(`demo/${url.split('/demo/')[1].split(/[?#]/)[0]}`), { url }).window.document;
// The procedure's draft, grounded on the deepest route as case 1035 would ground it: an address for each page to
// go through, a template made and tested for each page to clip.
const ARREARS = JSON.parse(read('demo/library/procedures/northshire-handbook/arrears-recovery.json'));
const arrears = draftFromProcedure(ARREARS, lib).flow;
arrears.name = 'Rent arrears recovery';
{
  const ids = routesOfFlow(arrears).find((r) => r.key.endsWith('r30=Yes')).pages;
  const reads = new Map(flattenSteps(ARREARS).map(({ step }) => [step.id, step.reads || []]));
  for (const p of arrears.pages.filter((x) => ids.includes(x.id))) {
    if (p.role === 'guide') p.url = `${B}cm/case-1035.html`;
    if (p.role !== 'input') continue;
    const profile = { id: `cm/${p.id}`, match: [`${B}cm/*`], fields: Object.fromEntries(p.procedure.flatMap((s) => reads.get(s)).map((k) => [k, `#${k}`])) };
    p.draft = { kind: 'extract', profile, tested: { ok: true, fields: {}, leaks: [], snapshot: canonical(profile) } };
  }
}
const local = { settings: { welcomed: '2026-11-24T09:00:00.000Z', stepsView: 'text' }, flows: [arrears] };
const session = {};
const area = (data, name) => ({
  get: async (keys) => structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in data).map((k) => [k, data[k]]))),
  set: async (patch) => {
    const changes = Object.fromEntries(Object.keys(patch).map((k) => [k, { oldValue: data[k], newValue: structuredClone(patch[k]) }]));
    Object.assign(data, structuredClone(patch));
    queueMicrotask(() => changed.listeners.forEach((fn) => fn(changes, name)));
  },
  remove: async (keys) => { for (const k of [keys].flat()) delete data[k]; },
  clear: async () => { for (const k of Object.keys(data)) delete data[k]; },
});
const sent = [];
let gatherFails = false;
let page = { id: 1, windowId: 1, active: true, url: `${B}index.html`, title: 'Demo' };
const runtime = events(), tabsUpdated = events(), tabsActivated = events();
globalThis.browser = {
  storage: { local: area(local, 'local'), session: area(session, 'session'), onChanged: changed },
  runtime: {
    id: 'extension', getURL: (p) => p, getManifest: () => ({ version: 'test' }), onMessage: runtime,
    sendMessage: async (msg) => { const out = await Promise.all(runtime.listeners.map((fn) => fn(msg, { id: 'extension' }))); return out.find((x) => x !== undefined); },
  },
  windows: { getCurrent: async () => ({ id: 1 }) },
  permissions: { contains: async () => true, request: async () => true, onAdded: events() },
  scripting: { executeScript: async () => [] },
  tabs: {
    query: async () => [page], get: async () => page, onUpdated: tabsUpdated, onActivated: tabsActivated,
    update: async (id, { url }) => { page = { ...page, url }; },
    sendMessage: async (id, msg) => {
      sent.push({ type: msg.type, url: page.url });
      const d = pageDoc(page.url);
      if (msg.type === 'powerloader:showValues') return { found: Object.keys(msg.fields).filter((k) => typeof msg.fields[k] !== 'string' || (msg.schema === 'powerloader-profile/2' ? E.locate(d, msg.fields[k], { schema: msg.schema }) : E.locate(d, E.locatorOf(msg.fields[k]))).length), shownIn: 0 };
      if (msg.type === 'powerloader:gatherValues') { if (gatherFails) throw new Error('gone'); return { toLeft: true, items: Object.keys(msg.fields).map((key) => ({ key, at: 0, y: null })) }; }
      if (msg.type === 'powerloader:ping') return true;
      if (msg.type === 'powerloader:applies') return msg.profiles.map((p) => E.profileApplies(p, page.url, d));
      if (msg.type === 'powerloader:extract') return { ...E.extract(d, msg.profile, { baseUrl: page.url }), url: page.url, title: d.title };
      if (msg.type === 'powerloader:pageText') return { text: d.body.textContent, url: page.url, title: d.title };
      if (msg.type === 'powerloader:values') return [];
      return null;
    },
  },
};
globalThis.fetch = async (url) => new Response(read(`extension/${url}`));
globalThis.Worker = class { postMessage() {} terminate() {} };
registerStorageWriter();
await import('../../extension/sidebar/sidebar.js');
const { mainControl } = await import('../../extension/sidebar/steps.js');

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (fn, what = 'UI') => { for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await tick(); } throw new Error(`${what} did not settle: ${doc.body.textContent.slice(0, 900)}`); };
const byKey = (k) => doc.querySelector(`[data-key="${k}"]`);
const go = async (file) => {
  page = { ...page, url: `${B}${file}` };
  tabsActivated.listeners.forEach((fn) => fn({ windowId: 1, tabId: 1 }));
  await tick(); await tick();
};
const flow = local.flows[0];
const text = (k) => byKey(k)?.textContent || '';
let fresh = null; // the case as it started, for the next one

test('a case that goes a way the flow hasn’t been shown: no automation from here, ground it first or carry on alone', async () => {
  // A flow made from a procedure starts with no form made: its form is on a route no case has taken yet.
  (await until(() => byKey(`start-flow-${flow.id}`), 'start card')).click();
  await until(() => local.case, 'case');
  fresh = structuredClone(local.case);
  // The case answers its way onto the route with no Universal Credit, and every step before it is done.
  const answer = { r5: 'Yes', r8: 'Yes', r12: 'Yes' };
  const fieldOf = (step) => Object.keys(flow.fields).find((k) => flow.fields[k].procedure === step);
  const c = structuredClone(local.case);
  for (const [step, value] of Object.entries(answer)) setManual(c, fieldOf(step), value);
  const steps = (await import('../../extension/lib/flows.js')).compileFlow(flow).files['steps.json'].steps;
  const caseLib = { ...lib, steps, fields: { ...lib.fields, ...flow.fields } };
  for (const s of steps) {
    if (s.id === 'p-r18a') break;
    if (stepNeeded(c, caseLib, s) !== false) markStep(c, s.id, true);
  }
  await browser.storage.local.set({ case: c });
  // The first step of the stretch waits on a decision the case hasn't answered: the question is asked there.
  const k17 = fieldOf('r17');
  const decide = await until(() => byKey('step-decide'), 'the decision asked');
  assert.match(decide.textContent, /^Does the client get Universal Credit\?/);
  assert.equal(byKey('step-by-hand-start'), null, 'no By hand before the step is known to be needed');
  byKey(`step-answer-${k17}-No`).click();
  await until(() => local.case.manual?.[k17] === 'No', 'the answer in the case');
  const start = await until(() => byKey('step-by-hand-start'), 'no automation from here');
  assert.match(start.textContent, /^No automation for this case from here yet\. This case has gone a way the flow hasn’t been shown/);
  assert.equal(byKey('step-go-p-r18a').getAttribute('aria-current'), 'step', 'the first step of the route is open');
  assert.match(text('step-body'), /By hand: not automated yet/);
  assert.match(text('step-body'), /Open Apply for a discretionary housing payment from the case’s Forms\./, 'the procedure’s words');
  // Grounding first: it is the primary button.
  assert.equal(byKey('step-ground').textContent, '✦ Ground this route with this case');
  assert.ok(byKey('step-ground').classList.contains('primary'));
  assert.equal(byKey('step-by-hand-go').textContent, 'Carry on alone');
  // Every step of the route is tagged By hand in the list.
  for (const id of ['p-r18a', 'p-r18c', 'p-r18e']) assert.match(byKey(`step-go-${id}`).parentElement.textContent, /By hand/, id);
  // Carry on alone: the choice is kept for this case, and isn't asked again.
  byKey('step-by-hand-go').click();
  await until(() => local.case.byHand?.includes('p-r18a') && byKey('step-by-hand-chosen'), 'carrying on by hand');
  assert.equal(byKey('step-by-hand-start'), null);
  assert.match(text('step-by-hand-chosen'), /^By hand for this case: no automation from here yet\./);
  assert.equal(local.case.log.at(-1).activity, 'by_hand');
  // The next steps of the route say nothing more about it; the one that reads the application's reference asks for it.
  byKey('step-done').click();
  await until(() => byKey('step-go-p-r18c')?.getAttribute('aria-current') === 'step', 'the next step');
  assert.equal(byKey('step-by-hand-start'), null, 'said once, where the stretch begins');
  byKey('step-done').click();
  await until(() => byKey('step-go-p-r18e')?.getAttribute('aria-current') === 'step', 'the step that reads the reference');
  assert.match(text('step-by-hand-types'), /^Type what this step would clip: the Application reference\./);
  assert.ok(byKey('step-var-dhpRef'));
  // ✦ Ground this route with this case, on every step of it, opens Build on this flow, at that step's page.
  assert.match(text('step-by-hand-chosen'), /✦ Ground this route with this case$/);
  byKey('step-ground').click();
  await until(() => local.settings.mode === 'build', 'Build');
  assert.equal(stepStatus(local.case, steps.find((s) => s.id === 'p-r18a'), caseLib), 'done');
  // Build, on the assistant's tab: the case's answers at the decisions so far, in the procedure's words, and nothing
  // sent until the person starts it. The case stays open.
  const intro = await until(() => byKey('as-intro'), 'the assistant’s tab');
  assert.match(intro.textContent, /^✦ Ground this route with this case/);
  assert.deepEqual([...byKey('as-grounding-answers').children].map((li) => li.querySelector('b').textContent), ['Yes', 'Yes', 'Yes', 'No']);
  assert.match(byKey('as-grounding-answers').lastElementChild.textContent, /^Does the client get Universal Credit\? No$/);
  assert.ok(local.case, 'the case is still open');
  // Here the remote AI is off, and that is the one reason given: its own case being open isn't one.
  assert.match(text('as-intro-why'), /Remote AI is off/);
  // Back to the case, at the step it came from.
  byKey('as-back-to-case').click();
  await until(() => local.settings.mode === 'casework' && byKey('step-go-p-r18e')?.getAttribute('aria-current') === 'step', 'back to the case');
});

test('a case that leaves the grounded route later: no automation from its first page off it', async () => {
  // Case 1011 follows the grounded route to its last decision but one, then answers it the other way, past the
  // pages not visited yet of a route it doesn't take: its first page off the route is where the notice is.
  const fieldOf = (step) => Object.keys(flow.fields).find((k) => flow.fields[k].procedure === step);
  const c = structuredClone(fresh);
  for (const [step, value] of Object.entries({ r5: 'Yes', r8: 'Yes', r12: 'Yes', r17: 'Yes', r21: 'The claimant', r23: 'No', r26: 'Yes' })) setManual(c, fieldOf(step), value);
  const steps = (await import('../../extension/lib/flows.js')).compileFlow(flow).files['steps.json'].steps;
  const caseLib = { ...lib, steps, fields: { ...lib.fields, ...flow.fields } };
  // Every step it needs done, in order, up to its first page not visited yet.
  let first = null;
  const passed = [];
  for (const s of steps) {
    const need = stepNeeded(c, caseLib, s);
    if (need === false) { if (s.notVisited) passed.push(s.id); continue; }
    if (s.notVisited) { first = s; break; }
    markStep(c, s.id, true);
  }
  assert.ok(first, 'a page off the grounded route');
  assert.ok(passed.length, 'pages not visited before it, on another route');
  await browser.storage.local.set({ case: c });
  (await until(() => byKey(`step-go-${first.id}`), 'its first page off the route')).click();
  await until(() => byKey(`step-go-${first.id}`)?.getAttribute('aria-current') === 'step', 'its first page off the route open');
  await until(() => byKey('step-by-hand-start'), 'no automation from here');
  assert.ok(byKey('step-by-hand-go'));
});

test('a page that two steps clip, each with its own template: on it, the step not done yet, clipped with its template', async () => {
  // Every page made on this route matches the case page, as a notice's date and its hearing date are both read
  // from the notice. With the steps before the second page to clip done, the case page is that page's.
  const c = structuredClone(fresh);
  const steps = (await import('../../extension/lib/flows.js')).compileFlow(flow).files['steps.json'].steps;
  const inputs = steps.filter((s) => s.role === 'input' && !s.notVisited);
  const [one, two] = inputs;
  assert.ok(one && two && one.profileId !== two.profileId, 'two pages to clip, two templates');
  for (const s of steps.slice(0, steps.indexOf(two))) {
    if (s.role === 'input') c.clips.push({ id: `clip-${s.id}`, source: `${s.profileId}|${B}cm/case-1035.html`, kind: 'extract', profile: { id: s.profileId, version: '' }, url: `${B}cm/case-1035.html`, capturedAt: '2026-12-11T09:00:00.000Z', values: {}, quotes: {}, records: [], extra: {} });
    else markStep(c, s.id, true);
  }
  // No step chosen from the list (the last test chose one): the Case tab follows the page.
  (await import('../../extension/sidebar/sidebar.js')).ui.view.step = null;
  await browser.storage.local.set({ case: c });
  await go('cm/case-1035.html');
  await until(() => byKey(`step-go-${two.id}`)?.getAttribute('aria-current') === 'step', `${two.id} open on its page`);
  const clip = await until(() => byKey('step-body')?.querySelector('[data-key="clip"]'), 'its Clip this page');
  clip.click();
  await until(() => local.case.clips.some((x) => x.profile?.id === two.profileId), `a clip with ${two.id}’s template`);
  assert.equal(local.case.clips.filter((x) => x.profile?.id === one.profileId).length, 1, 'the first page’s clip isn’t clipped again');
});

// ------------------------------------------------------------------ Visualise (docs/plans/visualise.md)

const all = (sel) => [...doc.querySelectorAll(sel)];

test('Visualise on the Case tab: the case’s steps as a graph, a step chosen on it opens under it, the steps as text a switch away', async () => {
  const c = structuredClone(fresh);
  (await import('../../extension/sidebar/sidebar.js')).ui.view.step = null;
  await browser.storage.local.set({ case: c });
  (await until(() => byKey('vw-case-tab-visualise'), 'the switch')).click();
  await until(() => byKey('steps-visual'), 'the graph');
  await until(() => local.settings.stepsView === 'visualise', 'the choice kept');
  assert.equal(byKey('steps-rail'), null, 'not the list as well');
  const steps = (await import('../../extension/lib/flows.js')).compileFlow(flow).files['steps.json'].steps;
  const key = `case-${c.id}`;
  const buttons = all(`[data-key^="vis-node-${key}-"]`);
  // A button for each step, and one for each of the procedure's 8 decisions: each says what it is.
  assert.equal(buttons.length, steps.length + 8);
  assert.match(byKey(`vis-node-${key}-${steps[0].id}`).textContent, /^1 · Visit: .*, to do$/);
  // The open step, under the graph, with its card: the first, as in the list.
  const title = () => doc.getElementById('vis-step-title')?.textContent || '';
  await until(() => title(), 'the open step');
  assert.match(title(), new RegExp(`^1\\. ${steps[0].name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(byKey('vis-step').querySelector('#step-body'), 'its card');
  // Choosing another step on the graph opens it there.
  byKey(`vis-node-${key}-${steps[2].id}`).click();
  await until(() => title().startsWith('3. '), 'the third step open');
  assert.equal(byKey(`vis-node-${key}-${steps[2].id}`).getAttribute('aria-current'), 'true');
  // A question isn't a step: choosing it changes nothing.
  all(`[data-key^="vis-node-${key}-q"]`)[0].click();
  await tick();
  assert.ok(title().startsWith('3. '));
  // The steps as text, a switch away, and kept.
  byKey('vw-case-tab-text').click();
  await until(() => byKey('steps-rail'), 'the list');
  await until(() => local.settings.stepsView === 'text', 'the choice kept');
  (await import('../../extension/sidebar/sidebar.js')).ui.view.step = null;
});

test('Visualise in Build: the flow’s pages grounded or not visited yet, a route, the cases that used it, and a page opened from it', async () => {
  await browser.storage.local.set({ case: null });
  // Two cases of this flow have ended: their paths, kept with their logs.
  const path = (how) => ({ schema: 'powerloader-path/1', flow: flow.id, grounding: how === 'byHand', answers: [], steps: [{ id: flow.pages[0].id, how }, { id: flow.pages[1].id, how: 'done' }] });
  const ended = (id, how) => ({ schema: 'powerloader-activity/1', case_id: id, forms: '', outcome: 'finished', started: '2026-12-10T09:00:00.000Z', ended: '2026-12-10T10:00:00.000Z', events: [], path: path(how) });
  await browser.storage.local.set({ processLog: [ended('case-a', 'done'), ended('case-b', 'byHand'), { ...ended('case-c', 'done'), path: { ...path('done'), flow: 'another' } }] });
  (await until(() => byKey('mode-build'), 'Build')).click();
  // The tab is on one of the flow's pages: Build opens the flow at it.
  (await until(() => byKey('fv-tab-visualise'), 'its Visualise tab')).click();
  await until(() => byKey('vis-flow'), 'the graph');
  const routes = routesOfFlow(local.flows[0]);
  assert.match(byKey('vis-route').closest('label').textContent, new RegExp(`^Routes: ${routes.filter((r) => r.grounded).length} of ${routes.length} grounded`));
  // Each page's button says whether it is grounded or not visited yet.
  const key = `flow-${flow.id}`;
  const notVisited = routes.find((r) => !r.grounded).pages.find((id) => !routes.some((r) => r.grounded && r.pages.includes(id)));
  assert.match(byKey(`vis-node-${key}-${notVisited}`).textContent, /, Not visited yet$/);
  assert.match(byKey(`vis-node-${key}-${flow.pages[0].id}`).textContent, /, Grounded$/);
  // A route chosen, then the cases: only this flow's two.
  const pick = (k, v) => { const el = byKey(k); el.value = v; el.dispatchEvent(new window.Event('change', { bubbles: true })); };
  pick('vis-route', routes[0].key);
  await until(() => byKey('vis-route').value === routes[0].key, 'a route chosen');
  await until(() => byKey('vis-cases'), 'the cases');
  assert.deepEqual([...byKey('vis-cases').options].map((o) => o.textContent), ['Don’t show cases', 'All 2 cases', '10 Dec · finished · grounded a route · by hand', '10 Dec · finished']);
  pick('vis-cases', 'all');
  await until(() => byKey('vis-cases').value === 'all', 'every case');
  // A page chosen: its words whole, and the way to it in the Flow builder.
  const p = local.flows[0].pages.find((x) => x.role === 'input');
  byKey(`vis-node-${key}-${p.id}`).click();
  await until(() => byKey('vis-detail'), 'the page chosen');
  assert.ok(text('vis-detail').includes(p.step.text), 'its words whole');
  byKey('vis-open-page').click();
  await until(() => byKey('fv-tab-manual')?.getAttribute('aria-selected') === 'true' && byKey('fl-page-name')?.value === p.name, 'its editor in the Flow builder');
});
