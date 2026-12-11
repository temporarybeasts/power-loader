// The Procedures tab and the procedure panel, in Build (docs/plans/procedures.md, *Making a flow from a
// procedure*): the library's and imported procedures, search, a procedure read as its steps, import and remove,
// Make a flow from this procedure, the systems, and the panel's places, Make it…, Not needed, What changed and the
// draft's notes; the validateFlow() warning; the backup; a redraw when storage changes. jsdom, the demo library,
// the real storage writer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { demoSet } from './helpers/library.js';
import { registerStorageWriter } from '../../extension/lib/storage.js';
import { LIMITS, flattenSteps } from '../../extension/lib/procedures.js';
import { exportFlow, importFlow } from '../../extension/lib/flows.js';
import { newPageDraft, togglePick } from '../../extension/lib/drafts.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const RSR = JSON.parse(read('demo/library/procedures/northshire-handbook/rent-support-review.json'));
const set = demoSet();
// A library flow made from the Change of circumstances procedure, and a procedure the library can't use.
set.files['flows/change-of-circumstances.flow.json'] = { ...set.files['flows/change-of-circumstances.flow.json'], procedure: { id: 'change-of-circumstances', version: '3', name: 'Change of circumstances', from: 'library', notNeeded: [] } };
set.files['procedures/broken.json'] = '{ not json';
set.manifest = { ...set.manifest, files: [...set.manifest.files, { path: 'procedures/broken.json', sha256: '0'.repeat(64) }] };

const dom = new JSDOM(read('extension/sidebar/sidebar.html'), { url: 'https://extension.invalid/sidebar/sidebar.html', pretendToBeVisual: true });
const { window } = dom;
const doc = window.document;
Object.assign(globalThis, { window, document: doc, DOMParser: window.DOMParser, Node: window.Node });
globalThis.CSS = window.CSS?.escape ? window.CSS : { escape: (s) => String(s).replace(/[^\w-]/g, (ch) => `\\${ch}`) };
const events = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, removeListener() {} });
const changed = events();
const local = { library: { current: set.commit, sets: { [set.commit]: set } }, settings: { welcomed: '2026-11-24T09:00:00.000Z', stepsView: 'text', mode: 'build' }, flows: [] };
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
let page = { id: 1, windowId: 1, active: true, url: 'http://localhost:8787/demo/cm/queue.html?case=HSG-1042#top', title: 'Your work queue' };
const runtime = events();
const tabsActivated = events();
const saved = [];
const blobs = new Map();
URL.createObjectURL = (blob) => { const u = `blob:test/${blobs.size}`; blobs.set(u, blob); return u; };
URL.revokeObjectURL = () => {};
globalThis.browser = {
  storage: { local: area(local, 'local'), session: area(session, 'session'), onChanged: changed },
  runtime: { id: 'extension', getURL: (p) => p, getManifest: () => ({ version: 'test' }), onMessage: runtime, sendMessage: async () => undefined },
  windows: { getCurrent: async () => ({ id: 1 }) },
  permissions: { contains: async () => true, request: async () => true, onAdded: events() },
  scripting: { executeScript: async () => [] },
  downloads: { download: async ({ url, filename }) => { saved.push({ filename, text: await blobs.get(url).text() }); return saved.length; }, onChanged: events() },
  tabs: {
    query: async () => [page], get: async () => page, onUpdated: events(), onActivated: tabsActivated, update: async (id, { url }) => { page = { ...page, url }; },
    sendMessage: async (id, msg) => (msg.type === 'powerloader:ping' ? true : msg.type === 'powerloader:applies' ? msg.profiles.map(() => false) : null),
  },
};
globalThis.fetch = async (url) => new Response(read(`extension/${url}`));
globalThis.Worker = class { postMessage() {} terminate() {} };
registerStorageWriter();
await import('../../extension/sidebar/sidebar.js');
const { updateFlow } = await import('../../extension/lib/core.js');

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (fn, what = 'UI') => { for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await tick(); } throw new Error(`${what} did not settle: ${doc.querySelector('main')?.textContent.slice(0, 900)}`); };
const byKey = (k) => doc.querySelector(`[data-key="${k}"]`);
const all = (sel) => [...doc.querySelectorAll(sel)];
const tabNamed = (name) => all('[role=tab]').find((t) => t.textContent === name);
const type = (el, value, ev = 'input') => { el.value = value; el.dispatchEvent(new window.Event(ev, { bubbles: true })); };
const text = (k) => byKey(k)?.textContent || '';
const pressConfirm = async (label) => { const dlg = await until(() => doc.querySelector('[role=dialog]'), 'dialog'); [...dlg.querySelectorAll('button')].find((b) => b.textContent === label).click(); };
// Files as an <input type=file> gives them, one bad and one too big to read.
const file = (name, body, size) => ({ name, size: size ?? body.length, text: async () => { if (size > LIMITS.bytes) throw new Error('a big file is never read'); return body; } });
const choose = async (files) => {
  const input = doc.getElementById('proc-import');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
};
const flowOf = () => local.flows.find((f) => f.procedure?.id === 'rent-support-review');
const stepCount = flattenSteps(RSR).length;

test('the Procedures tab lists the library’s procedures, says which were skipped and which are already a flow', async () => {
  (await until(() => tabNamed('Northshire Handbook'), 'Build tabs')).click();
  assert.deepEqual(all('[role=tab]').map((t) => t.textContent), ['Flows', 'Templates', 'Northshire Handbook']);
  await until(() => byKey('proc-library'), 'the library’s procedures');
  assert.deepEqual(all('[data-key="proc-library"] .fcard').map((r) => r.dataset.key), ['proc-library-arrears-recovery', 'proc-library-change-of-circumstances', 'proc-library-rent-support-review']);
  assert.match(text('proc-library-rent-support-review'), new RegExp(`version 2026-12-09 · ${stepCount} steps`));
  assert.match(doc.querySelector('main').textContent, /Northshire Handbook · 3Rent arrears recovery/);
  // Named after the one source the library's procedures come from, with nothing imported.
  assert.equal(text('proc-title'), 'Northshire Handbook');
  assert.match(doc.querySelector('main').textContent, /Start with a procedure from Northshire Handbook\./);
  // A procedure the library can't use is skipped and said; the rest of the library is used.
  assert.match(text('proc-skipped'), /1 procedure or note in your library was skipped\. The rest of the library is used/);
  assert.match(text('proc-skipped'), /procedures\/broken\.json: The file isn't JSON/);
  // Already a flow: the library's flow made from it, with a link.
  assert.match(text('proc-already-change-of-circumstances'), /Already a flow: Change of circumstances \(library\)/);
  assert.equal(byKey('proc-already-rent-support-review'), null);
  assert.match(doc.querySelector('main').textContent, /On this computer · 0imported from files/);
  assert.match(doc.querySelector('main').textContent, /None imported/);
});

test('search: every word, over steps, answers and values, ignoring case; nothing found says so', async () => {
  type(byKey('proc-search'), 'CAUGHT up');
  await until(() => !byKey('proc-library-rent-support-review'), 'filtered');
  assert.ok(byKey('proc-library-change-of-circumstances'), 'a nested question’s words');
  assert.equal(text('proc-found'), '1 procedure found');
  assert.equal(byKey('proc-found').getAttribute('role'), null, 'said through announce(), not a status of its own');
  await until(() => doc.getElementById('announce')?.textContent === '1 procedure found', 'the count said once typing pauses');
  type(byKey('proc-search'), 'monthly rent');
  await until(() => byKey('proc-library-rent-support-review'), 'a value’s name');
  type(byKey('proc-search'), 'SPELLING');
  await until(() => !byKey('proc-library-change-of-circumstances'), 'an answer');
  assert.ok(byKey('proc-library-rent-support-review'));
  type(byKey('proc-search'), 'zzz nothing');
  await until(() => /No procedure matches “zzz nothing”/.test(text('proc-found')), 'none');
  assert.match(text('proc-group-northshire-handbook'), /Northshire Handbook · 0.*None of these match\./);
  type(byKey('proc-search'), '');
  await until(() => byKey('proc-library-rent-support-review') && byKey('proc-library-change-of-circumstances'), 'all again');
});

test('there is no control that makes or edits a procedure, on the tab or in a procedure', async () => {
  // A step's button on Visualise's graph only chooses it, and says the procedure's words: not a control that writes.
  const controls = () => all('main button, main input, main select, main textarea, main [contenteditable]').filter((el) => !el.closest('.vis'));
  const check = () => {
    for (const el of controls()) {
      assert.ok(!['TEXTAREA', 'SELECT'].includes(el.tagName) && !el.hasAttribute('contenteditable'), `nothing to write a procedure in: ${el.outerHTML.slice(0, 80)}`);
      if (el.tagName === 'INPUT') assert.ok(['search', 'file', 'url'].includes(el.type), `only search, import and a system's address: ${el.outerHTML.slice(0, 80)}`);
      assert.doesNotMatch(el.textContent, /edit|new procedure|write|change (the|this) procedure/i, el.textContent);
    }
  };
  check();
  byKey('proc-open-library-rent-support-review').click();
  await until(() => byKey('proc-detail'), 'the procedure');
  check();
  byKey('proc-back').click();
  await until(() => byKey('proc-library'), 'back');
});

test('import: several files, one bad and one too big; each says why, and the bad ones are an error', async () => {
  const unknown = read('fixtures/procedures/valid/unknown-kind.json');
  const claim = JSON.parse(read('fixtures/procedures/valid/claim-review.json'));
  // Procedure text is untrusted: what looks like HTML is shown as text.
  const hostile = { ...claim, name: '<img src=x onerror="globalThis.pwned=1">Claim review', steps: [{ ...claim.steps[0], text: '<b>Open</b> the case' }, ...claim.steps.slice(1)] };
  await choose([file('unknown.json', unknown), file('wrong.json', '{"schema":"powerloader-procedure/1"}'), file('claim.json', JSON.stringify(hostile)), file('huge.json', '', LIMITS.bytes + 1)]);
  await until(() => byKey('proc-import-results'), 'the results');
  const lines = all('[data-key="proc-import-results"] p').map((p) => p.textContent);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^Imported .* \(\d+ warnings?: open it to read/);
  assert.match(lines[1], /^wrong\.json isn't kept: /);
  assert.match(lines[2], /^Imported <img src=x onerror="globalThis\.pwned=1">Claim review version 4$/);
  assert.match(lines[3], /^huge\.json isn't kept: The file is over 100000 bytes$/);
  assert.match(text('error-notice'), /wrong\.json isn't kept/, 'a file that isn’t kept is an error, which stays on screen');
  assert.deepEqual(local.procedures.map((b) => b.id), ['evidence-wait', 'claim-review']);
  await until(() => byKey('proc-here'), 'listed on this computer');
  // With imported ones too, the tab is Procedures, and the library's are under their source's name.
  assert.deepEqual(all('[role=tab]').map((t) => t.textContent), ['Flows', 'Templates', 'Procedures']);
  assert.equal(text('proc-title'), 'Procedures');
  assert.match(text('proc-group-northshire-handbook'), /^Northshire Handbook · 3Rent arrears recovery/);
  assert.match(text('proc-file-claim-review'), /<img src=x onerror/);
  assert.equal(doc.querySelector('#app img, #app b b'), null, 'no element made from a procedure’s text');
  assert.equal(globalThis.pwned, undefined);
  // A file whose id is here already replaces it, and says so. Pressing Import clears the last error.
  byKey('proc-import-btn').click();
  await choose([file('claim-5.json', JSON.stringify({ ...hostile, name: 'Claim review', version: '5' }))]);
  await until(() => /Replaced <img src=x onerror="globalThis\.pwned=1">Claim review version 4 with version 5/.test(text('proc-import-results')), 'replaced');
  assert.equal(local.procedures.length, 2);
  assert.equal(local.procedures[1].doc.version, '5');
  assert.equal(byKey('error-notice'), null, 'no error this time');
});

test('a procedure reads as its numbered steps, kinds and branches, values and warnings first; an imported one can be removed', async () => {
  byKey('proc-open-file-evidence-wait').click();
  await until(() => byKey('proc-detail'), 'the imported procedure');
  assert.equal(doc.activeElement, byKey('proc-back'), 'focus on the way back');
  const warnings = byKey('proc-warnings');
  assert.match(warnings.textContent, /warning/);
  assert.match(warnings.textContent, /doesn't know/);
  assert.ok(warnings.compareDocumentPosition(byKey('proc-make')) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'warnings at the top');
  assert.match(text('proc-steps'), /Other \(/, 'a kind this version doesn’t know is shown as other, with its own kind');
  byKey('proc-back').click();
  await until(() => byKey('proc-library'), 'back');
  assert.equal(doc.activeElement, byKey('proc-open-file-evidence-wait'), 'focus back on the procedure');
  // The library's: numbered in reading order, branches under their answers, the values, the written procedure.
  byKey('proc-open-library-rent-support-review').click();
  await until(() => byKey('proc-detail'), 'the library’s procedure');
  // Its summary, then what it says throughout, in full; no line about where it came from or how a flow is drafted.
  assert.match(byKey('proc-detail').textContent, /^ProcedureRent support reviewDecide whether .*A rent support review decides/s);
  assert.match(text('proc-intro'), /Who this applies to: every caseworker/);
  assert.equal(doc.querySelector('[data-key="proc-detail"] details'), null, 'not folded away');
  assert.doesNotMatch(byKey('proc-detail').textContent, /in your library, commit|Drafted at once|by rule, with no AI/);
  // Where its systems are isn't asked here: the assistant asks as it needs one.
  assert.equal(byKey('proc-systems'), null);
  const steps = all('[data-key^="proc-s-"]');
  assert.equal(steps.length, stepCount);
  assert.deepEqual(steps.slice(0, 4).map((li) => li.textContent.match(/^\d+\./)[0]), ['1.', '2.', '3.', '4.']);
  assert.match(byKey('proc-s-s3').textContent, /^3\. Decide Does the inbox have a referral/);
  assert.ok(byKey('proc-s-s4').closest('.proc-branch'), 'a branch’s step is indented under its answer');
  assert.ok(!byKey('proc-s-s6').closest('.proc-branch'));
  assert.match(byKey('proc-s-s3').textContent, /If “Yes”.*4\. Other Deal with it.*If “No”Nothing more: carry on\./s);
  assert.match(byKey('proc-s-s45').textContent, /Monthly rent is less than 885/);
  assert.match(byKey('proc-s-s41').textContent, /To: income\.team@example\.org/);
  assert.equal(all('[data-key="proc-values"] li').length, RSR.values.length);
  assert.match(text('proc-source'), /http:\/\/localhost:8787\/demo\/intranet\/rent-support-review\.html, updated 2026-12-09/);
  assert.equal(byKey('proc-warnings'), null, 'no warnings');
  byKey('proc-back').click();
  await until(() => byKey('proc-library'), 'back');
  // Remove: asked first; a library procedure has no Remove.
  assert.equal(byKey('proc-remove-rent-support-review'), null);
  byKey('proc-remove-evidence-wait').click();
  await pressConfirm('Remove it');
  await until(() => local.procedures.length === 1, 'removed');
  await until(() => !byKey('proc-file-evidence-wait'), 'gone from the list');
  assert.equal(doc.activeElement, byKey('proc-import-btn'));
});

test('Make a flow from this procedure drafts it by rule, keeps its notes, and opens it at the panel', async () => {
  // Where two of its systems are, kept on this computer before (by the assistant or the panel).
  await browser.storage.local.set({ procedureSystems: { cm: 'http://localhost:8787/demo/cm/queue.html', harbourHomes: 'https://partners.harbourhomes.example/tenancy' } });
  for (let i = 0; i < 5; i++) await tick(); // the sidebar's data has them
  byKey('proc-open-library-rent-support-review').click();
  // ✦ An AI action: with the remote AI off it says so, and the draft can still be made without the assistant.
  const make = await until(() => byKey('proc-make'), 'the procedure');
  assert.equal(make.textContent, '✦ Make a flow from this procedure');
  assert.equal(make.disabled, true);
  assert.equal(make.getAttribute('aria-describedby'), 'proc-make-why');
  assert.match(text('proc-make-why'), /^The ✦ Remote AI is off\. Open Settings, or make the draft without the assistant\.$/);
  byKey('proc-make-by-rule').click();
  await until(() => flowOf() && byKey('proc-panel'), 'the flow, open');
  const flow = flowOf();
  assert.equal(flow.id, 'f-rent-support-review');
  assert.deepEqual({ ...flow.procedure, doc: undefined, notes: undefined }, { id: 'rent-support-review', version: '2026-12-09', name: 'Rent support review', from: 'library', notNeeded: [], doc: undefined, notes: undefined });
  assert.deepEqual(flow.procedure.doc, RSR);
  assert.deepEqual(flow.procedure.notes.map((n) => n.code).sort(), ['clash', 'clash', 'email-placeholder', 'email-placeholder', 'email-recipient', 'email-recipient']);
  assert.equal(doc.querySelector('[role=tab][aria-selected=true]').textContent, 'Flows');
  assert.equal(doc.activeElement, byKey('proc-panel-title'), 'focus on the panel');
  // The systems known before it was made gave its pages their addresses.
  assert.equal(flow.pages.find((p) => p.id === 'p-s9').url, 'http://localhost:8787/demo/cm/queue.html');
  assert.equal(flow.pages.find((p) => p.id === 'p-s15').url, 'https://partners.harbourhomes.example/tenancy');
  assert.equal(flow.pages.find((p) => p.id === 'p-s1').url, '', 'Customer Messages isn’t known');
  tabNamed('Procedures').click();
  await until(() => byKey('proc-already-rent-support-review'), 'already a flow');
  assert.match(text('proc-already-rent-support-review'), /Already a flow: Rent support review$/);
  // A second flow from it gets an id of its own (then goes, so the rest is about the first).
  byKey('proc-open-library-rent-support-review').click();
  (await until(() => byKey('proc-make-by-rule'), 'the procedure')).click();
  await until(() => local.flows.some((f) => f.id === 'f-rent-support-review-2'), 'a second flow');
  await browser.storage.local.set({ flows: local.flows.filter((f) => f.id !== 'f-rent-support-review-2') });
  tabNamed('Procedures').click();
  await until(() => byKey('proc-already-rent-support-review'), 'the list');
});

test('the panel: every step’s place, every value’s state, the draft’s notes with the emails first', async () => {
  byKey('proc-flow-rent-support-review-0').click();
  await until(() => byKey('proc-panel'), 'the panel, from Already a flow');
  const flow = flowOf();
  assert.equal(all('[data-key^="proc-step-"]').length, stepCount);
  assert.match(text('proc-steps-title'), /all in the flow/);
  // The step's words whole; its page, drafted from them, isn't named again, and the button says Open (its name only
  // in the button's label).
  assert.match(text('proc-step-s1'), /Open the team inbox first\. Urgent referrals from partner organisations must be answered within 2 working days\.Page to visit: Open$/);
  assert.match(doc.querySelector('[data-key^="proc-go-s1-"]').getAttribute('aria-label'), /^Open the page Open the team inbox first/);
  assert.match(text('proc-step-s6'), /In the instructions of On the case page/);
  assert.match(text('proc-step-s3'), /Field: Does the inbox have a referral/);
  assert.match(text('proc-step-s45'), /Rule on Monthly rent, on /);
  assert.match(text('proc-step-s4'), /Only when “Does the inbox have a referral that is urgent and still open[^”]*” is “Yes”/);
  assert.doesNotMatch(text('proc-step-s4'), /…/, 'a procedure’s words are never cut');
  assert.equal(all('[data-key^="proc-value-"]').length, RSR.values.length);
  assert.match(text('proc-value-recommendation'), /✓ Typed by the caseworker/);
  assert.match(text('proc-value-monthlyRent'), /Not found on a page yet/);
  await updateFlow(flow.id, (f) => { f.fields.monthlyRent.bound = { page: 'p-s15', label: 'Monthly rent' }; });
  await until(() => /✓ Bound/.test(text('proc-value-monthlyRent')), 'bound');
  // Found on a page made to clip it; no field once the flow's field is gone.
  const tenancyType = flow.fields.tenancyType;
  await updateFlow(flow.id, (f) => { f.pages.find((p) => p.id === 'p-s15').draft = togglePick(newPageDraft({ url: 'https://partners.harbourhomes.example/tenancy', title: 'Tenancy' }), '#arrears', 'arrears'); delete f.fields.tenancyType; });
  await until(() => /✓ Found on Note the monthly rent/.test(text('proc-value-arrears')), `found: ${text('proc-value-arrears')}`);
  await until(() => /No field in the flow/.test(text('proc-value-tenancyType')), 'no field');
  // A long state wraps at a narrow width: nothing in the row keeps it on one line.
  assert.ok(!all('[data-key^="proc-value-"], [data-key^="proc-value-"] *').some((el) => /nowrap/.test(el.getAttribute('style') || '')));
  assert.equal(byKey('proc-value-arrears').querySelector('.pill').style.whiteSpace, 'normal');
  await updateFlow(flow.id, (f) => { delete f.pages.find((p) => p.id === 'p-s15').draft; f.fields.tenancyType = tenancyType; });
  await until(() => /Not found on a page yet/.test(text('proc-value-arrears')), 'as it was');
  // The notes: the email's first, with a way to its page, where the email editor says it too.
  const [first, second] = all('[data-key="proc-notes"] li');
  assert.equal(first.dataset.code, 'email-recipient');
  assert.match(first.textContent, /goes to \{email\}, as the procedure says: check it is who it should go to/);
  assert.match(second.textContent, /income\.team@example\.org.*check it is who it should go to/);
  byKey('proc-note-1-open').click();
  await until(() => byKey('fl-em-procedure'), 'the email’s editor');
  assert.match(text('fl-em-procedure'), /From the procedure: check before you use it.*income\.team@example\.org/);
  // A part set from the person's answer to the assistant: its mark and Keep it sit outside the box's label, so the
  // box is named by its part alone.
  const email = flowOf().pages.find((p) => p.role === 'email' && /income\.team/.test(p.email?.to || ''));
  await updateFlow(flow.id, (f) => { f.pages.find((p) => p.id === email.id).emailBy = { to: 'ai', cc: 'ai' }; });
  await until(() => byKey('fl-em-keep-to') && byKey('fl-em-keep-cc'), 'the marks');
  for (const [k, name] of [['to', 'To'], ['cc', 'Cc (optional)']]) {
    const box = byKey(`fl-em-${email.id}-${k}`);
    assert.equal(box.labels.length, 1);
    assert.equal(box.labels[0].textContent, name, `the ${k} box’s name`);
    assert.ok(!box.labels[0].contains(byKey(`fl-em-keep-${k}`)) && !box.labels[0].contains(byKey(`fl-em-by-ai-${k}`)));
  }
  assert.match(doc.getElementById(byKey(`fl-em-${email.id}-to`).getAttribute('aria-describedby')).textContent, /Addresses, separated by commas/);
  byKey('fl-em-keep-to').click();
  await until(() => !byKey('fl-em-keep-to'), 'kept');
  assert.deepEqual(flowOf().pages.find((p) => p.id === email.id).emailBy, { cc: 'ai' });
  assert.equal(doc.activeElement, byKey(`fl-em-${email.id}-to`), 'focus on the box');
  await updateFlow(flow.id, (f) => { delete f.pages.find((p) => p.id === email.id).emailBy; });
  byKey('fl-page-done').click();
  await until(() => byKey('proc-panel'), 'back to the flow');
});

test('a system set in the panel gives its address to the flow’s pages for it that have none', async () => {
  assert.equal(flowOf().pages.find((p) => p.id === 'p-s1').url, '');
  type(byKey('proc-sys-messages-url'), 'http://localhost:8787/demo/messages/inbox.html');
  byKey('proc-sys-messages-save').click();
  await until(() => flowOf().pages.find((p) => p.id === 'p-s1').url, 'the page has it');
  assert.equal(flowOf().pages.find((p) => p.id === 'p-s1').url, 'http://localhost:8787/demo/messages/inbox.html');
  assert.equal(local.procedureSystems.messages, 'http://localhost:8787/demo/messages/inbox.html');
  // Changed: pages that have an address keep it.
  byKey('proc-sys-cm-change').click();
  await until(() => byKey('proc-sys-cm-url'), 'change');
  type(byKey('proc-sys-cm-url'), 'http://localhost:8787/demo/cm/other.html');
  byKey('proc-sys-cm-save').click();
  await until(() => local.procedureSystems.cm.endsWith('other.html'), 'changed');
  assert.equal(flowOf().pages.find((p) => p.id === 'p-s9').url, 'http://localhost:8787/demo/cm/queue.html');
});

test('systems in the panel: the current page or a typed address, kept as its site and path only; a bad one is an error', async () => {
  assert.match(text('proc-sys-harbourHomes'), /Harbour Homes partner portal/);
  byKey('proc-sys-cm-change').click();
  (await until(() => byKey('proc-sys-cm-here'), 'changing')).click();
  await until(() => local.procedureSystems.cm === 'http://localhost:8787/demo/cm/queue.html', 'kept');
  assert.equal(local.procedureSystems.cm, 'http://localhost:8787/demo/cm/queue.html', 'never its query or fragment');
  await until(() => byKey('proc-sys-cm-known'), 'known');
  assert.ok(byKey('proc-sys-cm-change') && byKey('proc-sys-cm-forget'));
  await until(() => doc.activeElement === byKey('proc-sys-cm-change'), 'focus on Change, after Use the current page');
  byKey('proc-sys-harbourHomes-forget').click();
  await until(() => byKey('proc-sys-harbourHomes-url'), 'forgotten');
  for (const bad of ['ftp://files.example/x', 'https://me:secret@portal.example/']) {
    type(byKey('proc-sys-harbourHomes-url'), bad);
    byKey('proc-sys-harbourHomes-save').click();
    await until(() => byKey('error-notice'), `refused: ${bad}`);
    assert.equal(local.procedureSystems.harbourHomes, undefined);
    byKey('error-dismiss').click();
  }
  // The site rules apply as to any address: one they block isn't kept.
  await browser.storage.local.set({ settings: { ...local.settings, siteAccess: { rules: [{ id: 'b1', effect: 'deny', pattern: 'https://blocked.example/*' }] } } });
  await tick(); await tick();
  type(byKey('proc-sys-harbourHomes-url'), 'https://blocked.example/portal');
  byKey('proc-sys-harbourHomes-save').click();
  await until(() => /the site rules block it, so Harbour Homes partner portal can’t be there/.test(text('error-notice')), 'blocked');
  assert.equal(local.procedureSystems.harbourHomes, undefined);
  byKey('error-dismiss').click();
  // A host and port is no scheme: https:// is added. Save, then Keep, put focus on Change; Forget on the address.
  const save = async (typed, want) => {
    type(byKey('proc-sys-harbourHomes-url'), typed);
    byKey('proc-sys-harbourHomes-save').click();
    await until(() => local.procedureSystems.harbourHomes === want, `${typed} kept as ${want}: ${local.procedureSystems.harbourHomes}`);
    await until(() => doc.activeElement === byKey('proc-sys-harbourHomes-change'), 'focus on Change, after Save');
  };
  const forget = async () => {
    byKey('proc-sys-harbourHomes-forget').click();
    await until(() => !local.procedureSystems.harbourHomes, 'forgotten');
    await until(() => doc.activeElement === byKey('proc-sys-harbourHomes-url'), 'focus on the address, after Forget');
  };
  await save('portal.example:8443/rent', 'https://portal.example:8443/rent');
  byKey('proc-sys-harbourHomes-change').click();
  (await until(() => byKey('proc-sys-harbourHomes-cancel'), 'changing')).click();
  await until(() => doc.activeElement === byKey('proc-sys-harbourHomes-change'), 'focus on Change, after Keep');
  assert.equal(local.procedureSystems.harbourHomes, 'https://portal.example:8443/rent');
  await forget();
  await save('localhost:8787/demo/hh/tenancy.html', 'https://localhost:8787/demo/hh/tenancy.html');
  await forget();
  await save('partners.harbourhomes.example/tenancy?ref=HH-1', 'https://partners.harbourhomes.example/tenancy');
  // Forget, then set again.
  await forget();
  type(byKey('proc-sys-harbourHomes-url'), 'https://partners.harbourhomes.example/tenancy');
  byKey('proc-sys-harbourHomes-save').click();
  await until(() => local.procedureSystems.harbourHomes, 'again');
});

test('a removed page puts its steps back; the warning shows them; Not needed and Make it… place them again', async () => {
  byKey('fl-page-p-s28').click();
  await until(() => byKey('fl-page-rm'), 'the page’s editor');
  byKey('fl-page-rm').click();
  await pressConfirm('Remove it');
  await until(() => byKey('proc-panel') && !flowOf().pages.some((p) => p.id === 'p-s28'), 'removed');
  await until(() => /2 not in the flow yet/.test(text('proc-steps-title')), 'two steps back');
  assert.match(text('proc-step-s28'), /Not in the flow yet/);
  assert.match(text('proc-step-s29'), /Not in the flow yet/);
  // The warning, and Show them: only those steps, with focus on them.
  const warn = all('li.notice').find((li) => /2 procedure steps aren’t in the flow yet/.test(li.textContent));
  assert.ok(warn, 'the validateFlow() warning');
  assert.ok(warn.classList.contains('warn'), 'a warning, not a problem');
  byKey('fx-procedure-missing').click();
  await until(() => byKey('proc-missing-only')?.getAttribute('aria-pressed') === 'true', 'filtered');
  assert.deepEqual(all('[data-key^="proc-step-"]').map((li) => li.dataset.key), ['proc-step-s28', 'proc-step-s29']);
  assert.equal(doc.activeElement, byKey('proc-steps-title'));
  // Not needed: no longer listed among those not in the flow, so focus is on the list; then needed after all.
  byKey('proc-not-needed-s29').click();
  await until(() => flowOf().procedure.notNeeded.includes('s29'), 'not needed');
  await until(() => /1 procedure step isn’t in the flow yet/.test(doc.querySelector('main').textContent) && !byKey('proc-step-s29'), 'one left');
  assert.equal(doc.activeElement, byKey('proc-steps-title'));
  byKey('proc-missing-only').click();
  await until(() => byKey('proc-needed-s29'), 'all listed');
  assert.match(text('proc-step-s29'), /Not needed/);
  byKey('proc-needed-s29').click();
  await until(() => !flowOf().procedure.notNeeded.includes('s29'), 'needed again');
  await until(() => /Not in the flow yet/.test(text('proc-step-s29')), 'back');
  assert.equal(doc.activeElement, byKey('proc-step-s29'), 'focus stays on its step');
  // Make it…: what its kind is drafted as is chosen first; a line on a chosen page instead.
  byKey('proc-make-open-s28').click();
  await until(() => byKey('proc-make-s28'), 'Make it…');
  assert.equal(byKey('proc-make-open-s28').getAttribute('aria-expanded'), 'true');
  assert.equal(doc.querySelector('[data-key="proc-make-s28"] input:checked').value, 'guide');
  byKey('proc-make-s28-line').click();
  byKey('proc-make-s28-line').dispatchEvent(new window.Event('change', { bubbles: true }));
  const select = await until(() => byKey('proc-make-s28-page'), 'which page');
  select.value = 'p-s20';
  byKey('proc-make-s28-go').click();
  await until(() => flowOf().pages.find((p) => p.id === 'p-s20').procedure.includes('s28'), 'a line on that page');
  // A visit on a page to visit is that page’s, as coverage() says.
  await until(() => /Page to visit: Open the Employment/.test(text('proc-step-s28')), `placed: ${text('proc-step-s28')}`);
  assert.equal(doc.activeElement, byKey('proc-step-s28'), 'focus on its step, after Make it');
  assert.ok(byKey('proc-go-s28-p-s20') && byKey('proc-go-s20-p-s20'), 'each step’s link to a page is its own');
  byKey('proc-make-open-s29').click();
  await until(() => byKey('proc-make-s29-go'), 'Make it… for other words');
  assert.equal(doc.querySelector('[data-key="proc-make-s29"] input:checked').value, 'line');
  byKey('proc-make-s29-guide').click();
  byKey('proc-make-s29-guide').dispatchEvent(new window.Event('change', { bubbles: true }));
  await until(() => !byKey('proc-make-s29-page'), 'a page of its own needs no page');
  byKey('proc-make-s29-go').click();
  await until(() => flowOf().pages.some((p) => p.id === 'p-s29'), 'a page of its own');
  await until(() => doc.activeElement === byKey('proc-step-s29'), 'focus on its step');
  await until(() => /all in the flow/.test(text('proc-steps-title')), 'all placed');
  assert.ok(!all('li.notice').some((li) => /procedure steps? (aren’t|isn’t) in the flow/.test(li.textContent)), 'no warning');
  assert.equal(all('[data-key^="proc-step-"]').length, stepCount);
});

test('a step made under a question whose field is gone: always needed, said once under Check these, and dismissed', async () => {
  const flow = flowOf();
  const key = Object.keys(flow.fields).find((k) => flow.fields[k].procedure === 's10');
  const def = flow.fields[key];
  await updateFlow(flow.id, (f) => { f.pages = f.pages.filter((p) => p.id !== 'p-s11'); f.journey = f.journey.filter((x) => x !== 'p-s11'); delete f.fields[key]; });
  const make = async () => {
    await until(() => byKey('proc-make-open-s11'), 'not in the flow');
    byKey('proc-make-open-s11').click();
    (await until(() => byKey('proc-make-s11-go'), 'Make it…')).click();
    await until(() => byKey('proc-condition-s11'), 'always needed');
  };
  await make();
  assert.equal(text('proc-condition-s11'), 'Always needed: its question’s field is gone');
  assert.equal(doc.activeElement, byKey('proc-step-s11'), 'focus on its step');
  const lost = () => all('[data-key="proc-notes"] li').filter((li) => li.dataset.code === 'condition-lost');
  assert.equal(lost().length, 1);
  assert.match(lost()[0].textContent, /Step s11’s page, .*, is always needed: the flow no longer has the field for a question it is under/);
  // Its page removed: what was said goes with it. Made again: said once.
  byKey('fl-page-p-s11').click();
  (await until(() => byKey('fl-page-rm'), 'the page’s editor')).click();
  await pressConfirm('Remove it');
  await until(() => byKey('proc-panel') && !flowOf().pages.some((p) => p.id === 'p-s11'), 'removed');
  assert.equal(lost().length, 0);
  await make();
  assert.equal(flowOf().procedure.notes.filter((n) => n.code === 'condition-lost').length, 1);
  // Dismissed: gone, and focus on the next note.
  const notes = all('[data-key="proc-notes"] li').length;
  lost()[0].querySelector('[data-key$="-dismiss"]').click();
  await until(() => !flowOf().procedure.notes.some((n) => n.code === 'condition-lost') && !lost().length, 'dismissed');
  assert.equal(all('[data-key="proc-notes"] li').length, notes - 1);
  assert.match(doc.activeElement.dataset.key, /^proc-note-\d+-dismiss$/);
  // The field back, with a condition that isn't the procedure's answer: said so; then the procedure's.
  await updateFlow(flow.id, (f) => { f.fields[key] = def; f.pages.find((p) => p.id === 'p-s11').step.when = { field: key, is: 'equals', value: 'Yes' }; });
  await until(() => text('proc-condition-s11') === 'Its condition isn’t the procedure’s answer', 'a changed condition');
  await updateFlow(flow.id, (f) => { f.pages.find((p) => p.id === 'p-s11').step.when = { field: key, is: 'equals', value: 'No' }; });
  await until(() => !byKey('proc-condition-s11'), 'conditioned again');
});

test('What changed, between the copy the flow keeps and the library’s; Use this version', async () => {
  // Another source's copy is never offered while the flow's own source has the same copy.
  const imported = local.procedures;
  await browser.storage.local.set({ procedures: [...imported, { id: 'rent-support-review', doc: { ...RSR, version: '2027-01-05' }, file: 'rsr.json', importedAt: '2026-12-04T10:00:00.000Z' }] });
  await until(() => local.procedures.length === imported.length + 1, 'imported');
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(byKey('proc-newer'), null, 'the library has the copy the flow keeps');
  const older = structuredClone(RSR);
  older.version = '2026-11-02';
  older.steps = older.steps.filter((s) => s.id !== 's46');
  older.steps.find((s) => s.id === 's45').text = 'Check the monthly rent';
  older.steps.find((s) => s.id === 's45').check.below = 900;
  older.steps.find((s) => s.id === 's10').answers[1].answer = 'Yes, there is';
  older.values = older.values.filter((v) => v.id !== 'email');
  await updateFlow(flowOf().id, (f) => {
    Object.assign(f.procedure, { doc: older, version: older.version });
    for (const p of f.pages) if (Array.isArray(p.procedure)) p.procedure = p.procedure.filter((x) => x !== 's46');
  });
  await until(() => byKey('proc-newer'), 'a newer version');
  assert.match(text('proc-newer'), /Your library has version 2026-12-09 of this procedure; this flow keeps version 2026-11-02\./);
  assert.match(text('proc-newer'), /Nothing in the flow changes by itself/);
  // The imported copy, from another source, is a choice of its own.
  assert.match(text('proc-newer-text-file'), /^Also: This computer, imported from a file, has version 2027-01-05 of a procedure with this id\. The flow’s procedure came from your library: use this one only if it is the same procedure\.$/);
  assert.equal(text('proc-use-version-file'), 'Use the imported one');
  byKey('proc-changes').click();
  await until(() => byKey('proc-changes-list'), 'what changed');
  assert.equal(byKey('proc-changes').getAttribute('aria-expanded'), 'true');
  assert.equal(byKey('proc-changes-file').getAttribute('aria-expanded'), 'false');
  const lines = all('[data-key="proc-changes-list"] li').map((li) => li.textContent);
  assert.deepEqual(lines.map((l) => l.split(':')[0]), ['Step s46 is new', 'Step s10’s question has new answers', 'Step s45 has new words', 'Step s45 checks something else', 'Value email is new']);
  assert.match(lines[1], /conditions on its field may not match\. New: “Yes”\. Gone: “Yes, there is”\.$/);
  assert.match(lines[2], /“Check the monthly rent” is now “Check the monthly rent is less than £885\.”/);
  assert.equal(lines[3], 'Step s45 checks something else: Monthly rent is less than 885, was Monthly rent is less than 900. A rule made from it may not match');
  byKey('proc-use-version').click();
  await until(() => !byKey('proc-newer'), 'used: the flow’s own source matches, so the imported one isn’t offered');
  assert.deepEqual(flowOf().procedure.doc, RSR);
  assert.equal(flowOf().procedure.version, '2026-12-09');
  await until(() => /Not in the flow yet/.test(text('proc-step-s46')), 'its new step isn’t in the flow yet');
  assert.equal(doc.activeElement, byKey('proc-panel-title'));
  await browser.storage.local.set({ procedures: imported });
  await until(() => local.procedures.length === imported.length, 'as it was');
});

test('a flow from a file keeps no copy: the panel says so, and the library’s copy can be used', async () => {
  // The panel's state is the flow's: another flow's panel starts afresh.
  byKey('proc-missing-only').click();
  await until(() => byKey('proc-missing-only').getAttribute('aria-pressed') === 'true', 'only those not in the flow');
  const fromFile = importFlow(exportFlow(flowOf()));
  fromFile.name = 'From a file';
  await browser.storage.local.set({ flows: [...local.flows, fromFile] });
  byKey('fl-back-list').click();
  await until(() => byKey(`fl-open-${fromFile.id}`), 'the list');
  assert.match(text(`fl-procedure-${fromFile.id}`), /From the procedure Rent support review/);
  byKey(`fl-open-${fromFile.id}`).click();
  await until(() => byKey('proc-no-copy'), 'no copy');
  assert.match(text('proc-newer'), /Your library has version 2026-12-09 of this procedure; this flow keeps no copy of it/);
  assert.equal(byKey('proc-changes'), null, 'nothing to compare');
  byKey('proc-use-version').click();
  await until(() => local.flows.find((f) => f.id === fromFile.id).procedure.doc, 'the copy kept');
  await until(() => byKey('proc-steps-title'), 'its steps');
  assert.equal(byKey('proc-missing-only').getAttribute('aria-pressed'), 'false', 'another flow: every step listed');
  byKey('fl-back-list').click();
  await until(() => byKey('fl-new'), 'the list');
});

test('the tab redraws when imported procedures change elsewhere', async () => {
  tabNamed('Procedures').click();
  await until(() => byKey('proc-library'), 'the tab');
  await browser.storage.local.set({ procedures: [...local.procedures, { id: 'rough', doc: JSON.parse(read('fixtures/procedures/valid/rough.json')), file: 'rough.json', importedAt: '2026-12-04T10:00:00.000Z' }] });
  await until(() => byKey('proc-file-rough'), 'drawn');
  byKey('proc-open-library-change-of-circumstances').click();
  await until(() => byKey('proc-detail'), 'the procedure');
  assert.equal(byKey('proc-systems'), null, 'no systems asked for on the tab');
  byKey('proc-back').click();
});

test('the backup has the imported procedures and where their systems are', async () => {
  doc.querySelector('[data-key="sb-tab-settings"]').click();
  (await until(() => byKey('backup'), 'Back up')).click();
  await until(() => saved.length, 'saved');
  const backup = JSON.parse(saved.at(-1).text);
  assert.deepEqual(backup.procedures.map((b) => b.id), ['claim-review', 'rough']);
  assert.deepEqual(backup.procedureSystems, local.procedureSystems);
  assert.equal(backup.flows.length, local.flows.length);
  assert.match(doc.querySelector('main').textContent, /Backups hold settings, starred flows, your flows, the procedures you imported and where their systems are/);
});

// A library set like the demo's, with its procedures moved: { path in the demo: new path }.
function librarySet(commit, moves, sources) {
  const base = demoSet();
  const files = Object.fromEntries(Object.entries(base.files).map(([p, v]) => [moves[p] ?? p, v]));
  return { ...base, commit, files, manifest: { ...base.manifest, commit, sources, files: base.manifest.files.map((f) => ({ ...f, path: moves[f.path] ?? f.path })) } };
}
const RSR_PATH = 'procedures/northshire-handbook/rent-support-review.json';
const COC_PATH = 'procedures/northshire-handbook/change-of-circumstances.json';
const ARR_PATH = 'procedures/northshire-handbook/arrears-recovery.json';

test('a flat library: one From your library list, and the tab is Procedures', async () => {
  const was = structuredClone(local.library);
  const flat = librarySet('f1a7000', { [RSR_PATH]: 'procedures/rent-support-review.json', [COC_PATH]: 'procedures/change-of-circumstances.json', [ARR_PATH]: 'procedures/arrears-recovery.json' }, undefined);
  const imported = local.procedures;
  await browser.storage.local.set({ library: { current: flat.commit, sets: { [flat.commit]: flat } }, procedures: [] });
  (await until(() => tabNamed('Procedures'), 'the tab with no source')).click();
  await until(() => byKey('proc-library') && /From your library · 3/.test(doc.querySelector('main').textContent), 'one list');
  assert.deepEqual(all('[data-key="proc-library"] > .fcard').map((r) => r.dataset.key), ['proc-library-arrears-recovery', 'proc-library-change-of-circumstances', 'proc-library-rent-support-review']);
  assert.equal(byKey('proc-ungrouped'), null);
  assert.equal(text('proc-title'), 'Procedures');
  assert.match(doc.querySelector('main').textContent, /Start with a procedure\./);
  await browser.storage.local.set({ library: was, procedures: imported });
  await until(() => tabNamed('Procedures') && byKey('proc-group-northshire-handbook'), 'as it was');
});

test('a mixed library: a named source’s group, then those with no source under Procedures', async () => {
  const was = structuredClone(local.library);
  const mixed = librarySet('m1c0000', { [COC_PATH]: 'procedures/change-of-circumstances.json' }, { 'northshire-handbook': { name: 'Northshire Handbook' } });
  const imported = local.procedures;
  await browser.storage.local.set({ library: { current: mixed.commit, sets: { [mixed.commit]: mixed } }, procedures: [] });
  (await until(() => tabNamed('Procedures'), 'Procedures: some have no source')).click();
  await until(() => byKey('proc-ungrouped') && byKey('proc-group-northshire-handbook'), 'two groups');
  assert.match(text('proc-group-northshire-handbook'), /^Northshire Handbook · 2.*Rent support review/);
  assert.match(text('proc-ungrouped'), /^Procedures · 1.*Change of circumstances/);
  assert.ok(byKey('proc-group-northshire-handbook').compareDocumentPosition(byKey('proc-ungrouped')) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'those with no source last');
  await browser.storage.local.set({ library: was, procedures: imported });
  await until(() => tabNamed('Procedures') && byKey('proc-group-northshire-handbook') && !byKey('proc-ungrouped'), 'as it was');
});

test('a group of procedures is a row that opens to them, groups first; while searching, a group with a match is open', async () => {
  const was = structuredClone(local.library);
  const grouped = librarySet('9a0b000', {}, { 'northshire-handbook': { name: 'Northshire Handbook' } });
  grouped.files[RSR_PATH] = JSON.stringify({ ...JSON.parse(grouped.files[RSR_PATH]), group: 'rent' });
  grouped.manifest.groups = { rent: { name: 'Rent' } };
  const imported = local.procedures;
  await browser.storage.local.set({ library: { current: grouped.commit, sets: { [grouped.commit]: grouped } }, procedures: [] });
  (await until(() => tabNamed('Northshire Handbook'), 'the source’s tab')).click();
  const toggle = await until(() => byKey('proc-grp-lib-northshire-handbook-rent-toggle'), 'the group');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.match(toggle.textContent, /Rent1 procedure/);
  // The group first, then Rent arrears recovery and Change of circumstances, which have none, as they are; Rent support review is in the group, shut.
  assert.deepEqual(all('[data-key="proc-library"] .fcard').map((r) => r.dataset.key), ['proc-grp-lib-northshire-handbook-rent-toggle', 'proc-library-arrears-recovery', 'proc-library-change-of-circumstances']);
  toggle.click();
  await until(() => byKey('proc-library-rent-support-review'), 'opened');
  assert.equal(byKey('proc-grp-lib-northshire-handbook-rent-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, byKey('proc-grp-lib-northshire-handbook-rent-toggle'), 'focus stays on it');
  assert.ok(byKey('proc-grp-lib-northshire-handbook-rent').contains(byKey('proc-library-rent-support-review')));
  byKey('proc-grp-lib-northshire-handbook-rent-toggle').click();
  await until(() => !byKey('proc-library-rent-support-review'), 'shut again');
  // Searching opens it, by a step's words or the group's name.
  type(byKey('proc-search'), 'rent');
  await until(() => byKey('proc-library-rent-support-review') && byKey('proc-grp-lib-northshire-handbook-rent-head'), 'open while searching');
  assert.match(text('proc-grp-lib-northshire-handbook-rent-head'), /Rent1 procedure found/);
  type(byKey('proc-search'), '');
  await until(() => !byKey('proc-library-rent-support-review'), 'shut once the search is cleared');
  // A procedure's own view says its group.
  byKey('proc-grp-lib-northshire-handbook-rent-toggle').click();
  (await until(() => byKey('proc-open-library-rent-support-review'))).click();
  assert.equal((await until(() => byKey('proc-group-name'))).textContent, 'In the group Rent');
  byKey('proc-back').click();
  // An imported procedure's group is named by the library too; one the library doesn't name, by its id.
  const importedDoc = (id, group) => ({ ...structuredClone(RSR), id, name: `Imported ${id}`, group });
  await browser.storage.local.set({ procedures: [{ id: 'i1', doc: importedDoc('i1', 'rent'), file: 'i1.json', importedAt: '2026-12-09T00:00:00.000Z' }, { id: 'i2', doc: importedDoc('i2', 'unnamed'), file: 'i2.json', importedAt: '2026-12-09T00:00:00.000Z' }] });
  (await until(() => tabNamed('Procedures'), 'the tab with imported ones')).click();
  await until(() => byKey('proc-grp-file-rent-toggle') && byKey('proc-grp-file-unnamed-toggle'), 'the imported ones’ groups');
  assert.match(text('proc-grp-file-rent-toggle'), /^▸Rent1 procedure$/);
  assert.match(text('proc-grp-file-unnamed-toggle'), /^▸unnamed1 procedure$/);
  await browser.storage.local.set({ library: was, procedures: imported });
  await until(() => tabNamed('Procedures') && byKey('proc-group-northshire-handbook'), 'as it was');
});

test('a flow from a deep procedure, partly grounded: its routes, and pages not visited yet flagged, never a problem', async () => {
  const { canonical } = await import('../../extension/lib/hash.js');
  tabNamed('Northshire Handbook')?.click();
  (await until(() => byKey('proc-open-library-arrears-recovery'), 'the procedure')).click();
  (await until(() => byKey('proc-make-by-rule'), 'Make it by rule')).click();
  const ofArrears = () => local.flows.find((f) => f.procedure?.id === 'arrears-recovery');
  await until(() => ofArrears() && byKey('fl-routes'), 'the flow, with its routes');
  // Nothing grounded: every route not visited yet, and no problem for any page not made.
  assert.equal(doc.querySelector('[data-key="fl-routes"] > summary').textContent, 'Routes: 0 of 9 grounded');
  assert.equal(all('[data-key^="fl-route-"]').length, 9);
  assert.match(text('fl-route-0'), /^Are the arrears more than two months’ rent\? No Not visited yet$/);
  assert.match(text('fl-route-8'), /^Does a note say the client agreed to the housing element being paid to Harbour Homes\? No Not visited yet$/);
  assert.match(text('fl-not-visited'), /^Not visited yet: \d+ pages, on routes no case has taken\./);
  assert.ok(!all('.notice.bad').some((n) => /isn’t made yet/.test(n.textContent)), 'no page not made is shouted');
  // Ground the deepest route (case 1035's), as grounding with that case would: six routes are grounded with it,
  // as the others only add emails, and the date is kept.
  const flow = ofArrears();
  const deepest = 'r5=Yes>r8=Yes>r12=Yes>r17=Yes>r21=The claimant>r23=No>r26=No>r30=Yes';
  const { routesOfFlow } = await import('../../extension/lib/flows.js');
  const ids = routesOfFlow(flow).find((r) => r.key === deepest).pages;
  const reads = new Map(flattenSteps(flow.procedure.doc).map(({ step }) => [step.id, step.reads || []]));
  await updateFlow(flow.id, (f) => {
    for (const p of f.pages.filter((x) => ids.includes(x.id))) {
      if (p.role === 'guide') p.url = `http://localhost:8787/demo/${p.id}.html`;
      if (p.role !== 'input') continue;
      const profile = { id: `x-${p.id}`, match: ['http://localhost:8787/demo/*'], fields: Object.fromEntries(p.procedure.flatMap((s) => reads.get(s)).map((k) => [k, `#${k}`])) };
      p.draft = { kind: 'extract', profile, tested: { ok: true, fields: {}, leaks: [], snapshot: canonical(profile) } };
    }
  });
  await until(() => /Routes: 6 of 9 grounded/.test(doc.querySelector('[data-key="fl-routes"] > summary')?.textContent), 'six routes grounded');
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(ofArrears().procedure.grounded.map((g) => g.on), Array(6).fill(today));
  assert.match(text('fl-route-4'), /✓ Grounded \d+ [A-Z][a-z]+$/);
  assert.match(text('fl-route-3'), /Not visited yet$/, 'no Universal Credit: its form not made yet');
  const pill = () => doc.querySelector('[data-key="fl-not-visited"]').parentElement.querySelector('.sec-title .pill');
  // The procedure reads two values nothing uses: real warnings, still said.
  assert.equal(pill().textContent, '2 warnings');
  assert.deepEqual(all('.notice.warn').map((n) => n.textContent.split(/(?<=it)\b/)[0]).filter((t) => /gathered, but no form uses it/.test(t)).length, 2);
  await updateFlow(flow.id, (f) => { f.fields.clientId.manual = true; f.fields.employmentStatus.manual = true; });
  await until(() => pill().textContent === '✓ Ready for 6 of 9 routes', 'ready for the routes grounded');
  assert.equal(pill().className, 'pill', 'neither green nor a warning: three routes are still to ground');
  await browser.storage.local.set({ flows: local.flows.filter((f) => f.procedure?.id !== 'arrears-recovery') });
});
