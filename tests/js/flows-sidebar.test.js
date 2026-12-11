// Authoring a flow in the sidebar with no library connected: the form by hand, the page with the remote AI,
// then checked and exported. jsdom, the real storage writer, the real in-page agent on the demo pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { registerStorageWriter } from '../../extension/lib/storage.js';
import { agentOnDom } from './helpers/agent.js';
import { indexLibrary } from '../../extension/lib/library.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const dom = new JSDOM(read('extension/sidebar/sidebar.html'), { url: 'https://extension.invalid/sidebar/sidebar.html', pretendToBeVisual: true });
const { window } = dom;
const doc = window.document;
Object.assign(globalThis, { window, document: doc, DOMParser: window.DOMParser, Node: window.Node });
globalThis.CSS = window.CSS?.escape ? window.CSS : { escape: (s) => String(s).replace(/[^\w-]/g, (c) => `\\${c}`) };
const events = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, removeListener() {} });
const changed = events();
const local = {};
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
const pageDocs = new Map();
const pageDoc = (url) => {
  if (!pageDocs.has(url)) pageDocs.set(url, new JSDOM(read(`demo/${url.split('/demo/')[1]}`), { url }).window.document);
  return pageDocs.get(url);
};
const agents = new Map();
const agentFor = (url) => {
  if (!agents.has(url)) agents.set(url, agentOnDom(new JSDOM(read(`demo/${url.split('/demo/')[1]}`), { url, runScripts: 'outside-only' })));
  return agents.get(url);
};
let page = { id: 1, windowId: 1, active: true, url: 'http://localhost:8787/demo/index.html', title: 'Power Loader demo pages' };
const runtime = events(), tabsUpdated = events(), tabsActivated = events();
const E = globalThis.PowerLoaderExtract;
const saved = [];
// The files of a stored .zip (lib/zip.js), by path.
const unzip = (bytes) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = {};
  for (let i = 0; v.getUint32(i, true) === 0x04034b50;) {
    const size = v.getUint32(i + 18, true);
    const n = v.getUint16(i + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(i + 30, i + 30 + n));
    out[name] = new TextDecoder().decode(bytes.subarray(i + 30 + n, i + 30 + n + size));
    i += 30 + n + size;
  }
  return out;
};
let allowed = true;
let requests = 0;
const blobs = new Map();
URL.createObjectURL = (blob) => { const u = `blob:test/${blobs.size}`; blobs.set(u, blob); return u; };
URL.revokeObjectURL = () => {};
globalThis.browser = {
  storage: { local: area(local, 'local'), session: area(session, 'session'), onChanged: changed },
  runtime: {
    id: 'extension', getURL: (p) => p, getManifest: () => ({ version: 'test' }), onMessage: runtime,
    sendMessage: async (msg) => { const out = await Promise.all(runtime.listeners.map((fn) => fn(msg, { id: 'extension' }))); return out.find((x) => x !== undefined); },
  },
  windows: { getCurrent: async () => ({ id: 1 }) },
  permissions: { contains: async () => allowed, request: async () => { requests++; allowed = true; return true; }, onAdded: events() },
  scripting: { executeScript: async () => [] },
  downloads: { download: async ({ url, filename }) => { const blob = blobs.get(url); saved.push({ filename, text: await blob.text(), bytes: new Uint8Array(await blob.arrayBuffer()) }); return saved.length; }, onChanged: events() },
  tabs: {
    query: async () => [page], get: async () => page, onUpdated: tabsUpdated, onActivated: tabsActivated,
    update: async (id, { url }) => { page = { ...page, url }; },
    sendMessage: async (id, msg) => {
      const d = pageDoc(page.url);
      if (msg.type === 'powerloader:ping') return true;
      if (msg.type === 'powerloader:applies') return msg.profiles.map((p) => E.profileApplies(p, page.url, d));
      if (msg.type === 'powerloader:extract') return { ...E.extract(d, msg.profile, { baseUrl: page.url }), url: page.url, title: d.title };
      if (msg.type === 'powerloader:pageText') return { text: d.body.textContent, url: page.url, title: d.title };
      if (msg.type === 'powerloader:probe') return Object.fromEntries(Object.entries(msg.profile.fields).map(([k, s]) => [k, E.probe(d, s, { profile: msg.profile })]));
      if (/^powerloader:(pick|override)/.test(msg.type) || ['powerloader:labels', 'powerloader:labelledValues', 'powerloader:describeForm'].includes(msg.type)) return agentFor(page.url).ask(msg);
      if (msg.type === 'powerloader:values') return [...d.querySelectorAll('dd, td, h1')].map((el) => el.textContent.trim());
      if (msg.type === 'powerloader:capture') return { url: page.url, title: d.title, documentId: 'doc-1', html: `<!DOCTYPE html>\n${d.documentElement.outerHTML}` };
      return null;
    },
  },
};
// The gateway: the page profile request answers with selectors for the flow's fields, and one that isn't one.
const gatewayCalls = [];
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('http')) return new Response(read(`extension/${url}`));
  const body = JSON.parse(init.body);
  gatewayCalls.push(body);
  const reply = { name: 'Rent account', fields: { landlord: "page.valueFor('Landlord')", rentArrears: "page.valueFor('Arrears') | number", rentPerMonth: "page.valueFor('Monthly rent') | number", bogus: "page.locator('h1')" } };
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }] }));
};
globalThis.Worker = class { postMessage() {} terminate() {} };
registerStorageWriter();
await import('../../extension/sidebar/sidebar.js');

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (fn, what = 'UI') => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await tick(); } throw new Error(`${what} did not settle: ${doc.body.textContent.slice(0, 800)}`); };
const button = (label) => [...doc.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const byKey = (k) => doc.querySelector(`[data-key="${k}"]`);
const go = async (file) => {
  page = { ...page, url: `http://localhost:8787/demo/${file}`, title: pageDoc(`http://localhost:8787/demo/${file}`).title };
  tabsActivated.listeners.forEach((fn) => fn({ windowId: 1, tabId: 1 }));
  await tick(); await tick();
};
const type = (el, value, ev = 'change') => { el.value = value; el.dispatchEvent(new window.Event(ev, { bubbles: true })); };
const pick = (selector, extra = {}) => Promise.all(runtime.listeners.map((fn) => fn({ type: 'powerloader:picked', selector, ...extra }, { tab: { id: 1 } })));
const flow = () => local.flows[0];
// A form's box as the picker and describeForm name it (/2: by its label), and what a fill draft maps it to.
const box = (label) => `page.getByLabel('${label}', { exact: true })`;
const fills = (target) => (out().draft.profile.fields || []).find?.((f) => f.target === target)?.value;
const out = () => flow().pages.find((p) => p.role === 'output');
const inp = () => flow().pages.find((p) => p.role === 'input');

test('with no library, a flow is authored: the form by hand, the page with the AI, then checked and exported', async () => {
  // The first open shows the welcome over the whole sidebar, the rest inert: what to set up, a step at a time.
  await until(() => /Welcome to Power Loader/.test(doc.body.textContent), 'welcome');
  assert.equal(byKey('welcome').querySelector('[role=dialog]').getAttribute('aria-modal'), 'true');
  assert.ok(byKey('sb-frame').hasAttribute('inert'), 'the sidebar behind it is inert');
  assert.ok(local.settings.welcomed, 'only the first time');
  byKey('welcome-start').click();
  // The privacy model's download is right there, in the step; not done, the way on is Skip.
  await until(() => byKey('welcome-step-model'), 'the model step');
  assert.ok(byKey('set-model-load') && /Download and test the model/.test(byKey('set-model-load').textContent));
  assert.equal(byKey('welcome-next').textContent, 'Skip');
  byKey('welcome-next').click();
  await until(() => byKey('welcome-step-library'), 'the library step');
  assert.ok(byKey('welcome-connect'));
  byKey('welcome-back').click();
  await until(() => byKey('welcome-step-model'), 'back');
  // Closed without doing anything: the sidebar is as it was.
  byKey('welcome-close').click();
  await until(() => !byKey('welcome'), 'closed');
  assert.equal(byKey('sb-frame').hasAttribute('inert'), false);
  // The Privacy tab works with no library.
  doc.querySelector('[data-key="sb-tab-privacy"]').click();
  await until(() => /What to redact/.test(doc.body.textContent) && /Built-in patterns/.test(doc.body.textContent), 'privacy tab');
  [...doc.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Case').click();
  // No library and no flows: the start screen says so, and offers to connect one or to build a flow.
  await until(() => byKey('go-build'), 'start screen');
  assert.match(doc.body.textContent, /Connect your team’s forms library/);
  assert.match(byKey('no-flows').textContent, /no library connected, and no flows on this computer/);
  assert.ok(byKey('go-connect'));
  byKey('go-build').click();
  await until(() => doc.querySelector('.sb-head.mode-build'), 'Build');
  await until(() => local.settings.mode === 'build', 'the mode is kept');
  (await until(() => byKey('fl-new'), 'flows list')).click();
  // New flow: no procedures here, so it starts at the name; the remote AI is off, so describing it to the
  // assistant says why; building it manually is always there.
  await until(() => byKey('fl-start'), 'the first step');
  assert.equal(byKey('fl-start-title').textContent, 'Step 1 of 2: Name the flow');
  assert.equal(doc.activeElement, byKey('fl-start-name'));
  assert.equal(byKey('fl-start-step-library'), null, 'nothing to start from, so no step for it');
  assert.equal(byKey('fl-start-step-name').getAttribute('aria-current'), 'step');
  assert.equal(byKey('fl-start-describe-go').disabled, true);
  assert.match(byKey('fl-start-ai').textContent, /Remote AI is off/);
  byKey('fl-start-manual').click();
  const name = await until(() => byKey('fl-name'), 'new flow');
  assert.equal(doc.querySelector('[role=tab][aria-selected=true]').textContent, 'Flows');
  // Typed, then straight to Edit without leaving the box: the guidance is saved and still there on return.
  const guidance = 'Fill the DHP form. The landlord and arrears come from the Harbour Homes rent account. The caseworker writes the reason.';
  type(name, 'Rent arrears help', 'input');
  type(byKey('fl-guidance'), guidance, 'input');
  assert.equal(button(`Edit`)?.textContent, 'Edit');
  byKey(`fl-page-${out().id}`).click();
  await until(() => /Which form does this flow fill\?/.test(doc.body.textContent), 'page editor');
  assert.equal(flow().guidance, guidance);
  assert.equal(flow().name, 'Rent arrears help');
  byKey('fl-back').click();
  await until(() => byKey('fl-guidance')?.value === guidance, 'guidance shown again');
  assert.equal(byKey('fl-name').value, 'Rent arrears help');
  assert.match(doc.body.textContent, /1\. Forms to fill/);
  assert.match(doc.body.textContent, /Form to fill 1 isn’t made yet/);

  // The form to fill first: the sidebar says where to go, then the page is used.
  byKey(`fl-page-${out().id}`).click();
  // Not configured yet: use the page in this tab, or paste an address.
  await until(() => byKey('fl-bind') && /Use the current form/.test(byKey('fl-bind').textContent), 'choice');
  assert.doesNotMatch(doc.body.textContent, /This tab:/, 'the tab’s title is in Firefox’s title bar');
  assert.match(doc.body.textContent, /Or paste the form’s address/);
  // A pasted address is kept and opened in this tab, which then is the current page.
  byKey('fl-goto-url').value = 'http://localhost:8787/demo/dhp.html';
  byKey('fl-goto').click();
  await until(() => page.url.endsWith('/dhp.html') && out().url === 'http://localhost:8787/demo/dhp.html', 'navigated');
  await go('dhp.html');
  await until(() => !byKey('fl-bind').disabled, 'the current page can be used');
  byKey('fl-bind').click();
  await until(() => out().draft?.kind === 'fill', 'bound');
  assert.equal(out().name, pageDoc(page.url).title.split(/ [–|-] /)[0].trim(), 'named after the form');
  assert.equal(out().url, 'http://localhost:8787/demo/dhp.html');
  // No AI configured: the line and the button itself lead to where it's turned on, and the manual tool is there.
  assert.match(doc.body.textContent, /The ✦ Remote AI is off\. Turn it on in Settings, or make it by hand/);
  byKey('fl-ai').click();
  await until(() => doc.querySelector('[data-key="sb-tab-settings"]').getAttribute('aria-pressed') === 'true', 'sent to Settings');
  assert.equal(doc.getElementById('ai-setup').open, true, 'its section open');
  [...doc.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Flows').click();
  await until(() => byKey('fl-manual'), 'back to the page');
  byKey('fl-manual').click();
  const add = await until(() => byKey('fl-add'), 'typeahead');
  // Every box on the form is outlined, empty or not.
  const agentDoc = agentFor(page.url).doc;
  await until(() => agentDoc.querySelectorAll('[data-powerloader-pick]').length === agentDoc.querySelectorAll('input:not([type=hidden]), select, textarea').length, 'boxes outlined');
  assert.ok([...doc.querySelectorAll('#fl-add-list option')].some((o) => o.value === 'Landlord'), 'the form’s labels are offered');
  // A name the form itself uses maps its box straight away.
  add.value = 'Landlord';
  byKey('fl-add-go').click();
  await until(() => fills(box('Landlord')) === 'CaseData.landlord', 'mapped from the form’s label');
  // A new name waits for its box.
  byKey('fl-add').value = 'Rent arrears';
  byKey('fl-add-go').click();
  await until(() => /Now click the box for Rent arrears/.test(doc.body.textContent), 'waiting for its box');
  await pick(box('Arrears (£)'), { label: 'Arrears (£)', value: '' });
  await until(() => fills(box('Arrears (£)')) === 'CaseData.rentArrears', 'mapped');
  assert.equal(flow().fields.rentArrears.type, 'money');
  // Or click a box first, then name its field.
  await pick(box('Monthly rent (£)'), { label: 'Monthly rent (£)', value: '' });
  await until(() => /Selected on the page/.test(doc.body.textContent), 'selection');
  byKey('fl-add').value = 'Rent per month';
  byKey('fl-add-go').click();
  await until(() => fills(box('Monthly rent (£)')) === 'CaseData.rentPerMonth', 'mapped by selection');
  // A label from the form maps its own box straight away; the caseworker types this one.
  byKey('fl-add').value = 'Why is help needed';
  byKey('fl-add-go').click();
  await until(() => fills(box('Why is help needed?')), 'mapped from the form’s label');
  const key = fills(box('Why is help needed?')).replace('CaseData.', '');
  (await until(() => byKey(`fl-r-${key}-manual`), 'typed checkbox')).click();
  await until(() => flow().fields[key].manual, 'typed by the caseworker');
  await until(() => agentDoc.querySelector('#d-landlord').getAttribute('data-powerloader-field') === 'Landlord', 'badge on the page');
  byKey('fl-test').click();
  await until(() => out().draft.tested?.ok, 'tested');
  // Validated at each stage: nothing gathers the form's fields yet.
  byKey('fl-page-done').click();
  await until(() => /No page gathers Landlord, which a form requires/.test(doc.body.textContent), 'missing source');
  assert.ok(button('The caseworker types it'), 'each problem offers its fixes');
  assert.equal(agentDoc.querySelectorAll('[data-powerloader-pick]').length, 0, 'the form is left as it was');

  // The page to clip, with the remote AI.
  Object.assign(local.settings ||= {}, { schemaVersion: 1, aiConsent: '2026-11-24', ai: { baseUrl: 'https://gateway.invalid/v1', model: 'fast', auth: 'bearer', maxIterations: 3, maxHtmlChars: 120000, requestTimeoutMs: 120000, operationDeadlineMs: 300000 } });
  session.aiCredential = { baseUrl: 'https://gateway.invalid/v1', key: 'test-key' };
  (await (await import('../../extension/lib/policy.js')).getPolicy()).values.privacyModel.required = false;
  await browser.storage.local.set({ settings: local.settings });
  byKey(`fl-page-${inp().id}`).click();
  // A site Power Loader may not read yet: the same button asks Firefox first, then uses the page.
  allowed = false;
  await go('rent-account-1042.html');
  await until(() => /Firefox asks you to allow Power Loader on this site first/.test(doc.body.textContent), 'permission note');
  (await until(() => { const b = byKey('fl-bind'); return b && /Use the current page/.test(b.textContent) && !b.disabled && b; }, 'use this page')).click();
  await until(() => inp().draft?.kind === 'extract', 'bound');
  assert.equal(requests, 1, 'asked once, in the click');
  assert.doesNotMatch(inp().name, /Kowalska/, 'never named after the person on the page');
  (await until(() => { const b = byKey('fl-ai'); return b && !b.disabled && /Make the template with AI/.test(b.textContent) && b; }, 'ai button')).click();
  const dlg = await until(() => doc.querySelector('[role=dialog]'), 'preview');
  assert.match(dlg.textContent, /Flow guidance/);
  [...dlg.querySelectorAll('button')].find((b) => /✦ Send/.test(b.textContent)).click();
  await until(() => inp().draft.profile.fields.landlord === "page.valueFor('Landlord')", 'AI profile applied');
  const sent = gatewayCalls[0].messages[1].content;
  assert.match(sent, /^Guidance from the flow's author:\nFill the DHP form/);
  assert.match(sent, /"key":"landlord"/);
  assert.doesNotMatch(sent, new RegExp(`"key":"${key}"`), 'a field the caseworker types isn’t looked for');
  assert.doesNotMatch(JSON.stringify(gatewayCalls[0]), /Kowalska/, 'personal data stayed on this computer');
  assert.equal(inp().draft.profile.fields.bogus, undefined);
  assert.match(doc.body.textContent, /Check this · suggested by the AI/);
  byKey('fl-test').click();
  await until(() => inp().draft.tested?.ok, 'page tested');
  byKey('fl-page-done').click();
  await until(() => byKey('fl-export') && /✓ Ready to export/.test(doc.body.textContent), 'ready');

  // Export: one file with the flow and the library files it becomes.
  byKey('fl-export').click();
  await until(() => saved.length && flow().exported, 'exported');
  assert.equal(saved[0].filename, 'rent-arrears-help.flow.json');
  const file = JSON.parse(saved[0].text);
  assert.equal(file.schema, 'powerloader-flow/1');
  assert.match(file.exported.contentHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(indexLibrary({ files: file.files }, { approvedHosts: file.hosts }).problems, []);
  assert.doesNotMatch(saved[0].text, /Kowalska/);

  // Under More, in the flow's footer: the flow as a Playwright test, one .zip of a folder.
  assert.ok(byKey('fl-foot').contains(byKey('fl-export')), 'Export, Try and Done kept in view');
  assert.equal(byKey('fl-more').open, false);
  byKey('fl-more').open = true;
  byKey('fl-export-pw').click();
  assert.equal(byKey('fl-more').open, false, 'closed once chosen');
  await until(() => saved.length === 2, 'the Playwright test saved');
  assert.equal(saved[1].filename, 'rent-arrears-help-playwright.zip');
  const zipped = unzip(saved[1].bytes);
  assert.deepEqual(Object.keys(zipped).sort(), ['README.md', 'case.example.json', 'flow.spec.ts', 'playwright.config.ts', 'powerloader.ts'].map((f) => `rent-arrears-help-playwright/${f}`));
  const spec = zipped['rent-arrears-help-playwright/flow.spec.ts'];
  assert.match(spec, /data\["landlord"\] = \(await pl\.value\(\(await pl\.valueFor\(page, 'Landlord'\)\), null, \[\]\)\);/, 'the page read');
  assert.match(spec, /await pl\.fill\(page\.getByLabel\('Landlord', \{ exact: true \}\), x\)/, 'the form filled');
  assert.doesNotMatch(spec, /\.(click|press|submit)\(/, 'never a click or a submit');
  assert.doesNotMatch(saved[1].text, /Kowalska/, 'no case data');
  assert.match(doc.body.textContent, /Saved\. (Its README says how to run it|\d+ steps? couldn’t be written)/);
  byKey('fl-done').click();
  await until(() => byKey('fl-new') && /✓ Exported/.test(doc.body.textContent), 'list');
  // Edited again from the list, the saved guidance is shown.
  byKey(`fl-open-${flow().id}`).click();
  await until(() => byKey('fl-guidance')?.value.startsWith('Fill the DHP form'), 'guidance from storage');
  byKey('fl-done').click();
  await until(() => byKey('fl-new'), 'list again');
});

test('the flow guides the caseworker: a page to visit, steps with templated links, and a timeline of payments', async () => {
  byKey(`fl-open-${flow().id}`).click();
  (await until(() => byKey('fl-add-guide'), 'pages to visit')).click();
  const guide = () => flow().pages.find((p) => p.role === 'guide');
  await until(() => guide(), 'page to visit added');
  assert.match(doc.body.textContent, /3\. Pages to visit/);
  (await until(() => byKey(`fl-page-${guide().id}`), 'edit it')).click();
  await go('cases.html');
  (await until(() => { const b = byKey('fl-bind'); return b && /Use the current page/.test(b.textContent) && b; }, 'use this page')).click();
  await until(() => guide().url === 'http://localhost:8787/demo/cases.html', 'bound');
  assert.equal(guide().draft, null, 'nothing is read on a page to visit');
  // Its heading is text on the page, so it isn't used as the name: the author names it.
  assert.equal(guide().name, 'Page to visit 1');
  type(byKey('fl-page-name'), 'My cases');
  await until(() => guide().name === 'My cases', 'renamed');
  type(await until(() => byKey(`fl-step-${guide().id}`), 'instructions'), 'Pick up the oldest case marked New. Type its client number as the case reference.');
  await until(() => /oldest case/.test(guide().step?.text || ''), 'instructions saved');
  byKey('fl-ln-add').click();
  await until(() => guide().step.links.length === 1, 'link added');
  const link = guide().step.links[0];
  assert.equal(link.to, inp().id, 'a new link opens the next step');
  type(byKey(`fl-ln-${link.id}-url`), 'http://localhost:8787/demo/rent-account-{nope}.html');
  await until(() => /uses \{nope\}, which isn’t a field/.test(doc.body.textContent), 'bad name reported');
  type(byKey(`fl-ln-${link.id}-url`), 'http://localhost:8787/demo/rent-account-{ref}.html');
  type(byKey(`fl-ln-${link.id}-label`), 'Open the rent account');
  await until(() => guide().step.links[0].label === 'Open the rent account' && !/which isn’t a field/.test(doc.body.textContent), 'link saved');
  byKey('fl-page-done').click();
  await until(() => /The caseworker’s steps/.test(doc.body.textContent) && /1\. My cases/.test(doc.body.textContent), 'steps in order');
  assert.ok(byKey('fl-steps-ai'), 'the AI can write the steps from the guidance');

  // A timeline: pointers for the payments on the rent account, read from its table's rows.
  byKey('fl-tl-add').click();
  await until(() => byKey('fl-tl-name'), 'timeline editor');
  type(byKey('fl-tl-name'), 'Payments');
  byKey('fl-s-add-point').click();
  const series = () => flow().timelines[0].series[0];
  await until(() => series(), 'series added');
  const sid = `fl-s-${series().id}`;
  type(byKey(`${sid}-name`), 'Payments');
  type(byKey(`${sid}-rows`), '#payments tbody tr');
  type(byKey(`${sid}-label`), 'td:nth-of-type(2)');
  type(byKey(`${sid}-at`), 'td:nth-of-type(1)');
  type(byKey(`${sid}-shape`), 'square');
  await until(() => series().source.at === 'td:nth-of-type(1)' && series().shape === 'square', 'series saved');
  assert.equal(series().source.pageId, inp().id, 'the page to clip is chosen for you');
  await go('rent-account-1042.html');
  (await until(() => { const b = byKey(`${sid}-test`); return b && b; }, 'test button')).click();
  await until(() => /✓ 11 dated rows/.test(doc.body.textContent) && /Tenant payment: 2026-01-06/.test(doc.body.textContent), 'tested on the page');
  assert.ok(!JSON.stringify(flow()).includes('2026-01-06'), 'nothing from the page is kept in the flow');
  byKey('fl-tl-done').click();
  await until(() => /✓ Ready to export/.test(doc.body.textContent) && /✓ 1 series/.test(doc.body.textContent), 'ready, with its timeline');
  byKey('fl-done').click();
  await until(() => byKey('fl-new'), 'list again');
});

test('a case starts from the flow with no library: clipping its page, then filling its form', async () => {
  // Try it, on the flow's overview: the only way from Build to a case.
  byKey(`fl-open-${flow().id}`).click();
  (await until(() => byKey('fl-try'), 'overview')).click();
  await until(() => local.case, 'case started');
  await until(() => doc.querySelector('.sb-head.mode-casework'), 'Casework');
  assert.equal(doc.querySelector('[role=tab][aria-selected=true]').textContent, 'Case');
  assert.match(local.case.library.commit, /^flow-/);
  assert.deepEqual(local.case.library.flow, { id: flow().id, name: 'Rent arrears help' });
  assert.ok(local.library.sets[local.case.library.commit], 'the flow is stored as the set the case pins');
  assert.equal(local.library.current, undefined, 'and no library is connected');
  // The page to clip is recognised by the flow's profile.
  await go('rent-account-1042.html');
  (await until(() => button('Clip this page'), 'clip button')).click();
  await until(() => local.case.clips.length === 1, 'clipped');
  assert.equal(local.case.clips[0].values.landlord, 'Harbour Homes Ltd');
  assert.equal(local.case.clips[0].values.rentArrears, '1245.60');
  // The form to fill is recognised too.
  await go('dhp.html');
  await until(() => button('Fill this form'), 'fill');
  // A changed flow doesn't change the open case: it keeps the version it started with.
  const commit = local.case.library.commit;
  const { updateFlow } = await import('../../extension/lib/core.js');
  await updateFlow(flow().id, (f) => { f.name = 'Renamed'; });
  assert.equal(local.case.library.commit, commit);
  assert.ok(local.library.sets[local.case.library.commit]);
  // In Build, with the case still open: another can't start from a flow.
  byKey('mode-build').click();
  await until(() => byKey('fl-try') || byKey(`fl-open-${flow().id}`), 'Build');
  byKey(`fl-open-${flow().id}`)?.click();
  await until(() => byKey('fl-try'), 'overview');
  assert.equal(byKey('fl-try').disabled, true);
  assert.ok(local.case, 'the case stays open in Build');
  assert.match(doc.querySelector('.case-chip').textContent, /Active case/, 'its reference stays in the header');
  byKey('mode-casework').click();
  await until(() => doc.querySelector('.sb-head.mode-casework'), 'back to Casework');
});

test('the case shows its steps: the link waits for the case reference, then opens the next page; the timeline is the flow’s', async () => {
  [...doc.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Case').click();
  await go('cases.html');
  await until(() => byKey('steps-count') && /oldest case marked New/.test(doc.body.textContent), 'steps card');
  assert.match(byKey('step-on-page').textContent, /This step is done on the page/, 'a page to visit, in view: no main button');
  assert.match(doc.body.textContent, /you’re on it now/);
  const open = byKey('step-link-0');
  assert.equal(open.textContent, 'Open the rent account');
  assert.equal(open.disabled, true, 'it needs the case reference');
  assert.match(byKey('step-needs').textContent, /To go on, Power Loader needs the Case reference/);
  type(byKey('step-var-ref'), '1042', 'input');
  byKey('step-var-ref-use').click();
  await until(() => local.case.ref === '1042' && byKey('step-link-0') && !byKey('step-link-0').disabled, 'reference saved');
  byKey('step-link-0').click();
  await until(() => page.url === 'http://localhost:8787/demo/rent-account-1042.html', 'opened the next page');
  await until(() => local.case.steps?.[flow().pages.find((p) => p.role === 'guide').id]?.done, 'following the link completes the page to visit');
  assert.ok(local.case.log.some((e) => e.activity === 'follow_step_link'));
  // The Tools tab's timeline offers the flow's own, with the payments clipped from the rent account.
  [...doc.querySelectorAll('[role=tab]')].find((t) => t.textContent === 'Tools').click();
  [...(await until(() => doc.querySelectorAll('[role=tab]').length > 4 && doc.querySelectorAll('[role=tab]'), 'tools'))].find((t) => t.textContent === 'Timeline').click();
  const show = await until(() => byKey('tl-show'), 'show choice');
  assert.match(show.value, /^def:/, 'the flow’s timeline is shown first');
  assert.deepEqual([...show.querySelectorAll('option')].map((o) => o.textContent), ['Payments', 'Only the ticked dates', 'All dates in the case']);
  await until(() => doc.querySelectorAll('svg.tl-svg rect[width="11"]').length === 11, 'eleven square pointers');
  assert.match(doc.body.textContent, /6 Jan 2026 · Payments: Tenant payment/);
  type(show, 'all');
  await until(() => /Every period and date in the case/.test(doc.body.textContent), 'all dates');
});

test('Build: a page in view that isn’t in the flow is added as any of the three kinds; arriving on one in the flow opens it', async () => {
  byKey('mode-build').click();
  await until(() => doc.querySelector('.sb-head.mode-build'), 'Build');
  // No library and nothing imported: the procedures' tab is Procedures. The open flow has its Flow builder and
  // Visualise tabs (no ✦ Assistant: it isn't made from a procedure).
  assert.deepEqual([...doc.querySelectorAll('[role=tab]')].map((t) => t.textContent), ['Flows', 'Templates', 'Procedures', 'Flow builder', 'Visualise']);
  // The tab is on the rent account, a page of the open flow: Build opens it in its editor.
  await until(() => byKey('fl-step-of') && byKey('fl-page-name')?.value === inp().name, 'the page in view, in its editor');
  assert.match(byKey('fl-step-of').textContent, /^Step \d of Renamed$/);
  await tick(); await tick();
  byKey('fl-back').click();
  await until(() => byKey('fl-try'), 'overview');
  const before = flow().pages.length;
  for (const [file, role] of [['employment-1042.html', 'input'], ['referral.html', 'output'], ['index.html', 'guide']]) {
    await go(file);
    const card = await until(() => byKey('fl-add-here'), `add card on ${file}`);
    assert.match(card.textContent, /This tab isn’t in the flow/);
    const had = new Set(flow().pages.map((p) => p.id));
    byKey(`fl-add-here-${role}`).click();
    const made = await until(() => flow().pages.find((p) => !had.has(p.id) && p.role === role), `${role} page made`);
    assert.ok(made.draft || made.url, 'bound to the page in view');
    await until(() => byKey('fl-page-name')?.value === made.name, `${role} editor open`);
    assert.match(byKey('fl-step-of').textContent, /^Step \d+ of Renamed$/);
    assert.equal(flow().journey.at(-1), made.id, 'added at the end of the steps');
    (byKey('fl-page-done') || byKey('fl-back')).click();
    await until(() => byKey('fl-try'), `overview again after ${role}: ${doc.querySelector('[role=tabpanel]')?.textContent.slice(0, 300)}`);
  }
  assert.equal(flow().pages.length, before + 3);
  // Arriving on a page the flow has opens it in its editor.
  await go('cases.html');
  await until(() => byKey('fl-step-of'), 'arrived');
  assert.equal(byKey('fl-page-name').value, flow().pages.find((p) => p.role === 'guide' && /cases\.html/.test(p.url)).name);
  assert.equal(byKey('fl-add-here'), null, 'a page in the flow isn’t offered again');
  byKey('mode-casework').click();
  await until(() => doc.querySelector('.sb-head.mode-casework'), 'Casework');
});

test('Build: a step’s conditions in its editor: has no, has, a value’s option, more than one, each labelled, focus kept', async () => {
  byKey('mode-build').click();
  await until(() => doc.querySelector('.sb-head.mode-build'), 'Build');
  // A value with options, so "the case’s … is …" has something to offer.
  await browser.storage.local.set({ flows: [{ ...flow(), fields: { ...flow().fields, urgency: { label: 'Urgency', options: ['Urgent', 'Routine'] } } }] });
  await until(() => flow().fields.urgency, 'field added');
  await go('index.html');
  const target = () => flow().pages.find((p) => p.id === flow().journey[1]);
  for (let i = 0; i < 5 && !byKey(`fl-page-${target().id}`); i++) {
    (byKey('fl-back') || byKey(`fl-open-${flow().id}`))?.click();
    await tick(); await tick();
  }
  (await until(() => byKey(`fl-page-${target().id}`), 'the step in the overview')).click();
  const when = () => target().step?.when;
  const mode = await until(() => byKey('fl-when-is'), 'when editor');
  assert.equal(doc.querySelector(`label[for="${mode.id}"]`).textContent, 'This step is needed');
  assert.equal(byKey('fl-when').getAttribute('role'), 'group');
  // Only when: a condition, and focus on what it is.
  mode.focus();
  type(mode, 'when');
  await until(() => when()?.is === 'missing', 'a condition');
  await until(() => doc.activeElement === byKey('fl-when-is-0'), 'focus on the condition');
  assert.deepEqual([...byKey('fl-when-is-0').options].map((o) => o.textContent), ['the case has no …', 'the case has …', 'the case’s … is …']);
  for (const k of ['fl-when-is-0', 'fl-when-field-0']) assert.ok(doc.querySelector(`label[for="${byKey(k).id}"]`), `${k} is labelled`);
  // The case's … is …: only values with options are offered, and the first option is chosen.
  type(byKey('fl-when-is-0'), 'equals');
  await until(() => when()?.is === 'equals', 'equals');
  assert.deepEqual(when(), { field: 'urgency', is: 'equals', value: 'Urgent' });
  await until(() => byKey('fl-when-value-0'), 'the options');
  assert.deepEqual([...byKey('fl-when-field-0').options].map((o) => o.value), ['urgency']);
  assert.deepEqual([...byKey('fl-when-value-0').options].map((o) => o.textContent), ['Urgent', 'Routine']);
  assert.ok(doc.querySelector(`label[for="${byKey('fl-when-value-0').id}"]`), 'the option is labelled');
  type(byKey('fl-when-value-0'), 'Routine');
  await until(() => when()?.value === 'Routine', 'option saved');
  // More than one: all must hold. Focus goes to the new one; at ten there's no Add.
  for (let n = 1; n < 10; n++) {
    byKey('fl-when-add').focus();
    byKey('fl-when-add').click();
    await until(() => Array.isArray(when()) && when().length === n + 1, `condition ${n + 1}`);
    await until(() => doc.activeElement === byKey(`fl-when-is-${n}`), `focus on condition ${n + 1}`);
  }
  assert.equal(byKey('fl-when-add'), null);
  assert.match(byKey('fl-when').textContent, /at most 10 conditions/);
  assert.equal(byKey('fl-when-row-1').getAttribute('aria-label'), 'Condition 2');
  assert.match(byKey('fl-when-is').selectedOptions[0].textContent, /only when all of these hold/);
  assert.equal(byKey('fl-when-rm-1').textContent, 'Remove condition 2');
  // Taking one off keeps the others, and focus goes to Add.
  byKey('fl-when-rm-1').focus();
  byKey('fl-when-rm-1').click();
  await until(() => when().length === 9, 'one removed');
  assert.deepEqual(when()[0], { field: 'urgency', is: 'equals', value: 'Routine' });
  await until(() => doc.activeElement === byKey('fl-when-add'), 'focus on Add');
  // With no value that has options, choosing one is an error that stays on the page.
  const { urgency, ...rest } = flow().fields; // eslint-disable-line no-unused-vars
  await browser.storage.local.set({ flows: [{ ...flow(), fields: rest }] });
  await until(() => /urgency \(not a value of this flow\)/.test(byKey('fl-when-field-0')?.selectedOptions[0]?.textContent), 'the field gone, and the condition says so');
  assert.match(byKey('fl-when-value-0').selectedOptions[0].textContent, /^Routine \(not one of its options\)$/);
  type(byKey('fl-when-is-1'), 'equals');
  await until(() => /None of this flow’s values has options to choose from/.test(byKey('error-notice')?.textContent || ''), 'the error stays on the page');
  assert.equal(when()[1].is, 'missing', 'nothing changed');
  // In the flow's problems, the fix takes off that condition only.
  (byKey('fl-page-done') || byKey('fl-back')).click();
  (await until(() => byKey(`fx-when-${target().id}-0`), 'the problem’s fix')).click();
  await until(() => when().length === 8 && when().every((w) => w.field !== 'urgency'), 'that condition removed');
  (await until(() => byKey(`fl-page-${target().id}`), 'the step again')).click();
  await until(() => byKey('fl-when-is-2'), 'three conditions');
  // Always: no condition.
  type(byKey('fl-when-is'), 'always');
  await until(() => when() === undefined, 'always');
  assert.equal(byKey('fl-when-is-0'), null);
});
