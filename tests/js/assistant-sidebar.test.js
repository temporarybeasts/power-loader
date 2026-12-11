// The assistant in the sidebar (docs/plans/procedures.md, *The assistant*): ✦ Ground it with
// the assistant offered only with the remote AI on, the organisation allowing it and tool calling not found
// missing; a conversation started from the procedure panel through the real bundle, its preview, the tool-calling
// check, a question about where a system is, a change with Undo and What the assistant has seen; Close keeping
// nothing; Assistant's notes on the Procedures tab, edited and deleted. jsdom, the demo library, the real storage
// writer, a scripted gateway behind globalThis.fetch (the assistant's fetch wraps it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { demoSet } from './helpers/library.js';
import { registerStorageWriter } from '../../extension/lib/storage.js';
import { draftFromProcedure } from '../../extension/lib/procedures.js';
import { newPageDraft } from '../../extension/lib/drafts.js';
import { scriptedGateway } from '../tools/fake-gateway.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const RSR = JSON.parse(read('demo/library/procedures/northshire-handbook/rent-support-review.json'));
const set = demoSet();
const { flow: drafted } = draftFromProcedure(RSR, { fields: set.files['fields.json'] || {}, systems: { cm: 'http://localhost:8787/demo/cm/' }, at: '2026-12-04T09:00:00.000Z' });

const dom = new JSDOM(read('extension/sidebar/sidebar.html'), { url: 'https://extension.invalid/sidebar/sidebar.html', pretendToBeVisual: true });
const { window } = dom;
const doc = window.document;
Object.assign(globalThis, { window, document: doc, DOMParser: window.DOMParser, Node: window.Node });
globalThis.CSS = window.CSS?.escape ? window.CSS : { escape: (s) => String(s).replace(/[^\w-]/g, (ch) => `\\${ch}`) };
const events = () => ({ listeners: [], addListener(fn) { this.listeners.push(fn); }, removeListener() {} });
const changed = events();
const AI = { baseUrl: 'https://gateway.invalid/v1', model: 'fast', auth: 'bearer', api: 'openai-completions', maxIterations: 3, maxHtmlChars: 120000, requestTimeoutMs: 120000, operationDeadlineMs: 300000 };
const local = {
  library: { current: set.commit, sets: { [set.commit]: set } }, flows: [drafted], procedureSystems: { cm: 'http://localhost:8787/demo/cm/' },
  settings: { welcomed: '2026-11-24T09:00:00.000Z', mode: 'build', schemaVersion: 1 },
  assistantNotes: { '/memory/systems/cm.md': '# Case management\n\nA case is at /demo/cm/case-{id}.html.' },
};
const session = { aiCredential: { baseUrl: AI.baseUrl, key: 'test-key' } };
const area = (data, name) => ({
  get: async (keys) => structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in data).map((k) => [k, data[k]]))),
  set: async (patch) => {
    const changes = Object.fromEntries(Object.keys(patch).map((k) => [k, { oldValue: data[k], newValue: structuredClone(patch[k]) }]));
    Object.assign(data, structuredClone(patch));
    queueMicrotask(() => changed.listeners.forEach((fn) => fn(changes, name)));
  },
  // Reported as Firefox does, so the sidebar sees a case go.
  remove: async (keys) => {
    const gone = [keys].flat().filter((k) => k in data);
    const changes = Object.fromEntries(gone.map((k) => [k, { oldValue: data[k] }]));
    for (const k of gone) delete data[k];
    if (gone.length) queueMicrotask(() => changed.listeners.forEach((fn) => fn(changes, name)));
  },
  clear: async () => { for (const k of Object.keys(data)) delete data[k]; },
});
const sentToPage = []; // the messages to the page, by type: pick mode on and off
const toPage = []; // the same messages, whole
let pageText = 'Tenancy\nMonthly rent (£) 850.00';
let showFails = false; // the page can't show the look: the dialog instead
const page = { id: 1, windowId: 1, active: true, url: 'http://localhost:8787/demo/harbour/tenancy-HH-10234.html', title: 'Tenancy HH-10234' };
globalThis.browser = {
  storage: { local: area(local, 'local'), session: area(session, 'session'), onChanged: changed },
  runtime: { id: 'extension', getURL: (p) => p, getManifest: () => ({ version: 'test' }), onMessage: events(), sendMessage: async () => undefined },
  windows: { getCurrent: async () => ({ id: 1 }) },
  permissions: { contains: async () => true, request: async () => true, onAdded: events() },
  scripting: { executeScript: async () => [] },
  downloads: { download: async () => 1, onChanged: events() },
  tabs: {
    query: async () => [page], get: async () => page, onUpdated: events(), onActivated: events(), update: async () => {},
    sendMessage: async (id, msg) => (sentToPage.push(msg.type), toPage.push(msg), msg.type === 'powerloader:previewShow' && showFails ? Promise.reject(new Error('The page changed since it was read')) : {
      'powerloader:ping': true, 'powerloader:values': [], 'powerloader:labelledValues': [], 'powerloader:capture': { html: '<main><h1>Tenancy</h1><p>Monthly rent (£) 850.00</p></main>', url: page.url, title: page.title },
      'powerloader:pageText': { text: pageText, url: page.url, title: page.title },
      'powerloader:pickStart': { candidates: [] },
    }[msg.type] ?? (msg.type === 'powerloader:applies' ? msg.profiles.map(() => false) : null)),
  },
};
// Extension files from the folder; the gateway's address from the script. Anything else is a mistake.
let gateway = scriptedGateway([]);
globalThis.fetch = async (url, init) => {
  const u = typeof url === 'string' ? url : url.url;
  if (u.startsWith('https://gateway.invalid/')) return gateway.fetch(url, init);
  if (/^[a-z]+:/.test(u)) throw new Error(`An unexpected request to ${u}`);
  return new Response(read(`extension/${u}`));
};
globalThis.Worker = class { postMessage() {} terminate() {} };
registerStorageWriter();
await import('../../extension/sidebar/sidebar.js');
const { getPolicy } = await import('../../extension/lib/policy.js');
const { ctx } = await import('../../extension/sidebar/sidebar.js');
const { asUi, resumeAssistant } = await import('../../extension/sidebar/assistant.js');
(await getPolicy()).values.privacyModel.required = false;

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (fn, what = 'UI') => { for (let i = 0; i < 400; i++) { const v = fn(); if (v) return v; await tick(); } throw new Error(`${what} did not settle: ${doc.querySelector('main')?.textContent.slice(0, 900)}`); };
const byKey = (k) => doc.querySelector(`[data-key="${k}"]`);
const all = (sel) => [...doc.querySelectorAll(sel)];
const tabNamed = (name) => all('[role=tab]').find((t) => t.textContent === name);
const type = (el, value) => { el.value = value; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
const flowNow = () => local.flows.find((f) => f.id === drafted.id);
const setSettings = (patch) => browser.storage.local.set({ settings: { ...local.settings, ...patch } });
async function openFlow() {
  (await until(() => tabNamed('Flows'), 'the sidebar')).click();
  (await until(() => byKey(`fl-open-${drafted.id}`) || byKey('proc-panel'), 'the flow list')).click?.();
  await until(() => byKey('proc-panel'), 'the procedure panel');
}
const lastBody = (n) => JSON.stringify(gateway.requests[n].body.messages.at(-1));
// The start: sent without a preview, as nothing in it is from the browser. Its text as the gateway got it.
const startSent = async () => {
  await until(() => gateway.requests.some((r) => /What the assistant starts from|Help me ground this draft flow/.test(JSON.stringify(r.body.messages))), 'the start sent');
  assert.doesNotMatch(doc.querySelector('[role=dialog]')?.textContent || '', /What the assistant starts from/, 'no preview of the start');
  const r = gateway.requests.find((x) => /Help me ground this draft flow/.test(JSON.stringify(x.body.messages)));
  return r.body.messages.filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text).join(''))).join('\n');
};
const sendPreview = async (what) => {
  const dlg = await until(() => doc.querySelector('[role=dialog]'), `the preview of ${what}`);
  byKey('px-send').click();
  await until(() => !doc.querySelector('[role=dialog]'), 'the preview closed');
  return dlg;
};

// A page the assistant would read: shown on the page (the content script is told what to draw), with the pane's
// card to let it in. Returns the card and what the page was told to show.
const letPageIn = async () => {
  const card = await until(() => byKey('as-look-send') && byKey('as-pending'), 'the look’s card');
  assert.equal(byKey('as-pending-title').textContent, 'Check what the assistant will read');
  assert.equal(doc.querySelector('[role=dialog]'), null, 'no dialog: the page shows it');
  const shown = toPage.findLast((m) => m.type === 'powerloader:previewShow');
  assert.ok(shown, 'the page is told what to show');
  const text = card.textContent;
  const address = byKey('as-look-address').textContent;
  byKey('as-look-send').click();
  await until(() => toPage.some((m) => m.type === 'powerloader:previewEnd' && m.id === shown.id), 'the page put back');
  assert.equal(toPage.findLast((m) => m.type === 'powerloader:previewEnd').outcome, 'sent');
  return { text, address, shown };
};
const fromPage = (msg) => browser.runtime.onMessage.listeners.forEach((fn) => fn(msg, { tab: { id: page.id } }));

test('✦ Ground it with the assistant: offered only with the remote AI on, allowed, and tool calling not found missing', async () => {
  await openFlow();
  assert.equal(byKey('proc-assistant'), null, 'the remote AI is off');
  await setSettings({ aiConsent: '2026-11-24', ai: AI });
  await until(() => byKey('proc-assistant'), 'offered with the remote AI on');
  await setSettings({ toolCalling: { baseUrl: AI.baseUrl, model: AI.model, api: AI.api, ok: false, why: 'The model answered without calling the tool', at: '2026-12-04T09:00:00.000Z' } });
  await until(() => !byKey('proc-assistant'), 'not offered once the check found no tool calling');
  await setSettings({ toolCalling: undefined });
  await until(() => byKey('proc-assistant'), 'offered again');
  const policy = await getPolicy();
  policy.values.gateway.assistant = false;
  await setSettings({});
  await until(() => !byKey('proc-assistant'), 'not offered with the organisation’s gateway.assistant false');
  delete policy.values.gateway.assistant;
  await setSettings({});
  await until(() => byKey('proc-assistant'), 'offered');
});

test('a conversation: the check, the start preview, a system’s first page opened, a change, Undo, what it has seen, Close', async () => {
  gateway = scriptedGateway([
    { json: { choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [{ id: 'c', type: 'function', function: { name: 'report', arguments: '{"word":"OK"}' } }] } }] } },
    { text: 'Step 14 is on the Harbour Homes partner portal.', calls: [{ name: 'open_page', args: { page: 'p-s15', request: 'Please open a tenancy from the partner portal.' } }] },
    { calls: [{ name: 'write_file', args: { file_path: '/flow/fields/tenancyType.md', content: '---\nbound: "typed"\n---\n' } }] },
    { text: 'Tenancy type is typed by the caseworker.' },
  ]);
  // Every announcement, as a screen reader would hear it.
  const heard = [];
  // The conversation is said only (#announce-quiet): it is on the page, so it is never a toast.
  const ear = new dom.window.MutationObserver(() => { const t = doc.getElementById('announce-quiet')?.textContent; if (t && t !== heard.at(-1)) heard.push(t); });
  ear.observe(doc.body, { subtree: true, childList: true, characterData: true });
  byKey('proc-assistant').click();
  await until(() => byKey('as-pane'), 'the pane');
  assert.equal(byKey('as-title').textContent, '✦ Assistant');
  const start = await startSent();
  // The procedure, named by the library's source it comes from.
  assert.match(start, /# Rent support review \(procedure rent-support-review, version 2026-12-09, from Northshire Handbook\)/);
  assert.match(start, /Case management/, 'the system note, in the start');
  // Harbour Homes' first page: the person opens it, and their tab says where the system is.
  await until(() => byKey('as-pending'), 'the request');
  assert.equal(doc.activeElement, byKey('as-pending-title'), 'focus on the request');
  // The card says the tab's address is kept and its shape shared, so its shape goes without a preview.
  assert.match(byKey('as-open-system').textContent, /Power Loader keeps where Harbour Homes partner portal is on this computer, from this tab’s address\. The assistant only sees its shape\./);
  // The system's name is bold in the request.
  assert.ok([...byKey('as-pending').querySelectorAll('.as-ask-text b')].every((b) => /partner portal|Harbour Homes/.test(b.textContent)));
  byKey('as-open-done').click();
  await until(() => local.procedureSystems.harbourHomes, 'the address kept');
  assert.equal(local.procedureSystems.harbourHomes, 'http://localhost:8787/demo/harbour/');
  // Only the page itself is shown first, on the page: what the assistant will see of it.
  const look = await letPageIn();
  assert.equal(look.shown.text, 'Tenancy\nMonthly rent (£) 850.00', 'the page checks it still shows what was read');
  assert.equal(look.address, 'It also sees the page’s address as its shape: http://localhost:8787/demo/{part}/{part}', 'its address as its shape');
  assert.doesNotMatch(look.text, /partner portal is at/, 'not the system’s address');
  await until(() => /Tenancy type is typed by the caseworker/.test(byKey('as-log').textContent), 'the answer');
  assert.equal(doc.querySelector('[role=dialog]'), null, 'no other preview');
  // From a tenancy's page: the system, never the tenancy (its reference isn't kept, nor given to the flow's pages).
  assert.match(JSON.stringify(gateway.requests.map((r) => r.body)), /Harbour Homes partner portal is at http:\/\/localhost:8787\/demo\/\{part\}\/(?!\{)/);
  assert.equal(gateway.requests.length, 4);
  assert.equal(local.settings.toolCalling.ok, true, 'the check kept with its connection');
  assert.ok(!JSON.stringify(gateway.requests.slice(1).map((r) => r.body)).includes('tenancy-HH-10234'), 'the address’s shape only');
  assert.equal(flowNow().fields.tenancyType.bound, 'typed');
  // The log is a plain list under a heading; each entry is said once, through announce().
  assert.equal(byKey('as-log').getAttribute('role'), null);
  assert.equal(byKey('as-log').getAttribute('aria-live'), null);
  assert.equal(byKey('as-log').getAttribute('aria-labelledby'), 'as-log-title');
  await new Promise((r) => setTimeout(r, 50));
  ear.disconnect();
  const said = (re) => heard.filter((t) => re.test(t)).length;
  assert.equal(said(/Assistant: Step 14 is on the Harbour Homes partner portal\./), 1, heard.join(' | '));
  assert.equal(said(/Assistant’s change: Tenancy type is typed by the caseworker/), 1, heard.join(' | '));
  assert.equal(said(/Assistant: Tenancy type is typed by the caseworker\./), 1, heard.join(' | '));
  assert.equal(said(/You: /), 0, 'what the person did isn’t said back');
  assert.ok(!/Assistant/.test(doc.getElementById('announce')?.textContent || ''), 'no toast for the conversation');
  assert.match(byKey('as-log').textContent, /Assistant’s change: Tenancy type is typed by the caseworker/);
  assert.match(byKey('as-undo').textContent, /^Undo last change$/);
  // What it has seen: each entry with its text.
  assert.match(byKey('as-seen').textContent, /What the assistant has seen · \d+/);
  // Undo: not while the flow has changed since; then the last change, then the one before.
  const { updateFlow } = await import('../../extension/lib/core.js');
  const was = flowNow().guidance;
  await updateFlow(drafted.id, (f) => { f.guidance = 'Mine'; });
  await until(() => byKey('as-undo')?.disabled && /Undo isn’t available: The flow has changed since/.test(byKey('as-undo').title || ''), 'Undo off, saying why on its tooltip');
  assert.equal(byKey('as-undo-why'), null, 'not as a line under the conversation');
  await updateFlow(drafted.id, (f) => { if (was === undefined) delete f.guidance; else f.guidance = was; });
  await until(() => byKey('as-undo') && !byKey('as-undo').disabled, 'Undo back');
  byKey('as-undo').click();
  await until(() => flowNow().fields.tenancyType.bound === undefined, 'undone');
  byKey('as-undo').click();
  await until(() => !flowNow().pages.some((p) => p.url === 'http://localhost:8787/demo/harbour/'), 'the system’s address taken off its pages');
  // Close: nothing of it kept.
  byKey('as-close').click();
  await until(() => !byKey('as-pane') && byKey('proc-assistant'), 'closed');
  assert.equal(doc.activeElement, byKey('proc-assistant'));
});

test('make_template through the pane: the page’s editor opens and the pane stays, with the assistant’s question in it', async () => {
  const { updateFlow } = await import('../../extension/lib/core.js');
  await updateFlow(drafted.id, (f) => { f.pages.find((p) => p.id === 'p-s15').draft = newPageDraft({ url: page.url, title: 'Tenancy' }); });
  await setSettings({ toolCalling: { baseUrl: AI.baseUrl, model: AI.model, api: AI.api, ok: true, at: '2026-12-04T09:00:00.000Z' } });
  gateway = scriptedGateway([
    { calls: [{ name: 'make_template', args: { page: 'p-s15' } }] },
    { calls: [{ name: 'ask_user', args: { question: 'Is the tenancy page the one in your tab?', options: ['Yes', 'No'] } }] },
    { text: 'Thanks.' },
  ]);
  await openFlow();
  (await until(() => byKey('proc-assistant'), 'offered')).click();
  await startSent();
  // The page's own ✦ template request, shown on the page too (its values drawn by their words), not in the dialog;
  // not sent here.
  await until(() => byKey('as-look-cancel'), 'the template request’s card');
  assert.equal(byKey('as-pending-title').textContent, 'Check what the AI gets to make the template');
  assert.equal(doc.querySelector('[role=dialog]'), null, 'no dialog');
  assert.match(byKey('as-look-also').textContent, /^With it: .*\.$/);
  const shown = toPage.findLast((m) => m.type === 'powerloader:previewShow');
  assert.equal(shown.text, pageText, 'drawn on the page as it reads now');
  assert.match(shown.words.title, /what the AI gets to make the template/);
  byKey('as-look-cancel').click();
  await until(() => toPage.findLast((m) => m.type === 'powerloader:previewEnd')?.id === shown.id, 'the page put back');
  // The conversation stays on its tab, with the question; the page's editor is open in the Flow builder.
  await until(() => byKey('as-pending'), 'the question, on the assistant’s tab');
  assert.ok(byKey('as-pane'));
  assert.equal(doc.activeElement, byKey('as-pending-title'));
  // Under the assistant's tab the page isn't marked: pick mode (the builder's outlines) is off.
  const picking = () => sentToPage.filter((t) => /^powerloader:pick(Start|Stop)$/.test(t)).at(-1) === 'powerloader:pickStart';
  assert.equal(picking(), false, 'no outlines on the page under the assistant’s tab');
  byKey('fv-tab-manual').click();
  await until(() => byKey('fl-back'), 'the page’s editor, in the Flow builder');
  await until(() => picking(), 'the outlines on, in the Flow builder');
  assert.ok(!byKey('proc-panel') && !byKey('as-pane'), 'not the overview, and not the conversation');
  assert.match(byKey('fv-tab-assistant').textContent, /asks you/, 'the assistant’s tab says it is waiting');
  byKey('fv-tab-assistant').click();
  await until(() => byKey('as-option-0'), 'back to the question');
  await until(() => !picking(), 'the outlines off again under the assistant’s tab');
  // GOV.UK radios, one answer, the last always Something else.
  assert.deepEqual(all('[data-key="as-pending"] input').map((i) => [i.type, i.labels[0]?.textContent]), [['radio', 'Yes'], ['radio', 'No'], ['radio', 'Something else']]);
  assert.equal(byKey('as-pending').querySelector('legend').textContent, 'Is the tenancy page the one in your tab?');
  byKey('as-option-0').click();
  byKey('as-answer-send').click();
  await until(() => /Thanks\./.test(byKey('as-log').textContent), 'the conversation goes on');
  assert.match(byKey('as-log').textContent, /The assistant couldn’t: The person didn’t send the template request/);
  assert.equal(gateway.requests.length, 3, 'nothing for the cancelled template request');
  assert.match(lastBody(2), /The person chose “Yes”/);
  byKey('as-close').click();
  await until(() => !byKey('as-pane'), 'closed');
  byKey('fl-back').click();
  await until(() => byKey('proc-panel'), 'the overview');
});

test('a case opening elsewhere closes the assistant', async () => {
  gateway = scriptedGateway([{ text: 'Ready.' }]);
  (await until(() => byKey('proc-assistant'), 'offered')).click();
  await startSent();
  await until(() => /Ready\./.test(byKey('as-log')?.textContent || ''), 'started');
  await browser.storage.local.set({ case: { id: 'c1', flowId: drafted.id, started: '2026-12-04T10:00:00.000Z' } });
  await until(() => !byKey('as-pane'), 'closed when the case opened');
  assert.equal(session.assistantOpen, undefined, 'nothing to carry on');
  await browser.storage.local.remove('case');
  delete local.case;
  await setSettings({});
});

test('the sidebar closing mid-conversation: opened again, it says so, and carries on from the flow as it is', async () => {
  gateway = scriptedGateway([{ text: 'Ready.' }, { text: 'Carrying on from the draft.' }]);
  (await until(() => byKey('proc-assistant'), 'offered')).click();
  await startSent();
  await until(() => /Ready\./.test(byKey('as-log')?.textContent || ''), 'started');
  assert.equal(byKey('as-about').textContent, 'Work with the assistant to build a flow from the Rent support review procedure. This conversation is lost when the sidebar closes.');
  assert.deepEqual(session.assistantOpen, { flowId: drafted.id }, 'the flow it is open on, for the browser session');
  // The sidebar closes: its page goes, and the conversation with it. The next one starts afresh.
  asUi.session.close();
  Object.assign(asUi, { flowId: null, session: null, starting: false, log: [], pending: null, view: null });
  await resumeAssistant(ctx());
  const card = await until(() => byKey('as-interrupted'), 'the conversation, said to have ended');
  assert.match(card.textContent, /What the assistant changed in the flow is kept/);
  assert.match(byKey('as-resume-todo').textContent, /^\d+ pages? of \d+ (isn’t|aren’t) made and tested yet\.$/);
  assert.equal(doc.activeElement, byKey('as-resume'), 'focus on carrying on');
  assert.match(doc.getElementById('announce').textContent, /ended when the sidebar closed/);
  const before = gateway.requests.length;
  byKey('as-resume').click();
  await until(() => /Carrying on from the draft/.test(byKey('as-log')?.textContent || ''), 'carried on');
  // A new conversation, told that an earlier one ended and that the draft holds what it changed.
  assert.match(JSON.stringify(gateway.requests[before].body.messages), /Help me carry on grounding this draft flow\. An earlier conversation/);
  assert.match(byKey('as-log').textContent, /Carried on with the assistant on this flow/);
  assert.deepEqual(session.assistantOpen, { flowId: drafted.id });
  byKey('as-close').click();
  await until(() => !byKey('as-pane'), 'closed');
  assert.equal(session.assistantOpen, undefined, 'closed by the person: nothing to carry on');
  // Not now: the offer goes, and the flow's tabs are as usual.
  await browser.storage.session.set({ assistantOpen: { flowId: drafted.id } });
  await resumeAssistant(ctx());
  (await until(() => byKey('as-resume-not-now'), 'offered again')).click();
  await until(() => !byKey('as-interrupted') && byKey('fv-tab-manual')?.getAttribute('aria-selected') === 'true', 'gone');
  assert.equal(session.assistantOpen, undefined);
  // A flow no longer on this computer: nothing to say.
  await browser.storage.session.set({ assistantOpen: { flowId: 'f-gone' } });
  await resumeAssistant(ctx());
  assert.equal(asUi.interrupted, null);
  assert.equal(session.assistantOpen, undefined);
});

test('the assistant asks for a page and waits: It’s open shows the person what it will see, and the turn goes on', async () => {
  gateway = scriptedGateway([
    { calls: [{ name: 'open_page', args: { request: 'Please open a tenancy from the partner portal.', page: 'p-s15' } }] },
    { text: 'That’s the tenancy page.' },
  ]);
  (await until(() => byKey('proc-assistant'), 'offered')).click();
  await startSent();
  await until(() => byKey('as-pending'), 'the request');
  assert.equal(doc.activeElement, byKey('as-pending-title'), 'focus on the request');
  assert.equal(byKey('as-pending-title').textContent, 'Open a page in your tab');
  assert.match(byKey('as-pending').textContent, /Please open a tenancy from the partner portal\./);
  assert.doesNotMatch(byKey('as-pending').textContent, /This tab:/, 'the tab’s title is in Firefox’s title bar, not repeated');
  assert.equal(byKey('as-message'), null, 'no message box: the answer is the request’s');
  assert.equal(byKey('as-working'), null, 'not working while the assistant waits for the person');
  assert.ok(byKey('as-stop'), 'Stop is still there');
  byKey('as-open-done').click();
  const look = await letPageIn();
  assert.equal(look.shown.text, 'Tenancy\nMonthly rent (£) 850.00');
  await until(() => /That’s the tenancy page\./.test(byKey('as-log').textContent), 'the conversation goes on');
  const bubbles = [...byKey('as-log').children].map((li) => [li.className, li.textContent]);
  const asked = bubbles.findIndex(([c, t]) => c === 'as-them' && /Please open a tenancy/.test(t));
  assert.ok(asked > 0, 'the request, kept as the assistant’s bubble');
  assert.equal(bubbles[asked + 1][0], 'as-you', 'then the person’s answer, on their side');
  assert.match(bubbles[asked + 1][1], /^You: It’s open: Tenancy HH-10234\./);
  assert.equal(bubbles.at(-1)[0], 'as-them');
  byKey('as-close').click();
  await until(() => !byKey('as-pane'), 'closed');
});

test('a look shown on the page: a value clicked there switched, the exact text, a page that changed; not let in, nothing of it is sent; where the page can’t show it, the dialog', async () => {
  pageText = 'Tenancy\nMonthly rent (£) 850.00\nContact jo.bloggs@example.org';
  gateway = scriptedGateway([
    { calls: [{ name: 'open_page', args: { request: 'Please open a tenancy from the partner portal.', page: 'p-s15' } }] },
    { text: 'All right, I won’t read it.' },
    { calls: [{ name: 'open_page', args: { request: 'Please open the tenancy again.', page: 'p-s15' } }] },
    { text: 'Read it.' },
  ]);
  try {
    (await until(() => byKey('proc-assistant'), 'offered')).click();
    await startSent();
    (await until(() => byKey('as-open-done'), 'the request')).click();
    await until(() => byKey('as-look-send'), 'the look’s card');
    const shown = toPage.findLast((m) => m.type === 'powerloader:previewShow');
    assert.equal(shown.text, pageText);
    const at = pageText.indexOf('jo.bloggs');
    assert.deepEqual(shown.spans.map(({ start, end, redact, label, toggle }) => ({ start, end, redact, label, toggle })), [{ start: at, end: at + 'jo.bloggs@example.org'.length, redact: true, label: 'Email 1', toggle: true }]);
    assert.match(byKey('as-pending').textContent, /1 value redacted/);
    assert.match(byKey('as-look-covered').textContent, /jo\.bloggs@example\.org → Email 1/);
    // A click on the page: from another tab, or for another look, it is ignored.
    const key = shown.spans[0].key;
    fromPage({ type: 'powerloader:previewToggle', id: 'another', key });
    browser.runtime.onMessage.listeners.forEach((fn) => fn({ type: 'powerloader:previewToggle', id: shown.id, key }, { tab: { id: 99 } }));
    await tick();
    assert.equal(byKey('as-look-plain'), null, 'nothing switched');
    fromPage({ type: 'powerloader:previewToggle', id: shown.id, key });
    await until(() => byKey('as-look-plain'), 'switched from the page');
    assert.match(byKey('as-pending').textContent, /1 sent as written/);
    const update = await until(() => toPage.findLast((m) => m.type === 'powerloader:previewUpdate'), 'the page told');
    assert.equal(update.id, shown.id);
    assert.equal(update.spans[0].redact, false, 'the page draws it as sent as written');
    // Switched back in the card.
    byKey(`as-look-switch-${key}`).click();
    await until(() => !byKey('as-look-plain'), 'redacted again');
    await until(() => toPage.findLast((m) => m.type === 'powerloader:previewUpdate').spans[0].redact === true, 'the page told again');
    // Text the person selected on the page and redacted there: added, covered, its kind theirs to choose.
    fromPage({ type: 'powerloader:previewRedact', id: shown.id, text: 'Monthly rent' });
    await until(() => toPage.findLast((m) => m.type === 'powerloader:previewUpdate')?.spans.some((x) => x.start === pageText.indexOf('Monthly rent') && x.redact && /^Reference \d$/.test(x.label)), 'covered on the page');
    assert.match(byKey('as-look-covered').textContent, /Monthly rent → Reference \d/);
    const kind = byKey('as-look-covered').querySelector('select');
    kind.value = 'person_name';
    kind.dispatchEvent(new window.Event('change', { bubbles: true }));
    await until(() => /Monthly rent → Name \d/.test(byKey('as-look-covered').textContent), 'its kind changed');
    // Sent as written again: simply not redacted, as before (no outline as a value found and sent as written).
    [...byKey('as-look-covered').querySelectorAll('li')].find((li) => /Monthly rent/.test(li.textContent)).querySelector('[data-key^="as-look-switch-"]').click();
    await until(() => !/Monthly rent/.test(byKey('as-look-covered')?.textContent || ''), 'not redacted');
    assert.doesNotMatch(byKey('as-look-plain')?.textContent || '', /Monthly rent/);
    await until(() => !toPage.findLast((m) => m.type === 'powerloader:previewUpdate').spans.some((x) => x.start === pageText.indexOf('Monthly rent')), 'not drawn on the page');
    // The exact text: the dialog on the same choices; cancelled, back to the card.
    byKey('as-look-exact').click();
    const dlg = await until(() => doc.querySelector('[role=dialog]'), 'the exact text');
    assert.match(dlg.textContent, /\(£\) 850\.00/);
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click();
    await until(() => !doc.querySelector('[role=dialog]') && byKey('as-look-send'), 'the card again');
    // The page changed under it: sent only from the exact text.
    fromPage({ type: 'powerloader:previewChanged', id: shown.id });
    await until(() => byKey('as-look-changed'), 'said');
    assert.equal(byKey('as-look-send').disabled, true);
    byKey('as-look-cancel').click();
    await until(() => /All right, I won’t read it\./.test(byKey('as-log').textContent), 'the turn goes on');
    assert.equal((await until(() => toPage.findLast((m) => m.type === 'powerloader:previewEnd'), 'the page put back')).outcome, 'cancelled');
    assert.match(byKey('as-log').textContent, /You: Didn’t send it the page\./);
    assert.doesNotMatch(JSON.stringify(gateway.requests.map((r) => r.body)), /850\.00|Contact jo|jo\.bloggs/, 'nothing of the page sent');
    // Where the page can't show it: the dialog, as before.
    showFails = true;
    type(await until(() => byKey('as-message'), 'the message box'), 'Try again');
    byKey('as-send').click();
    (await until(() => byKey('as-open-done'), 'asked again')).click();
    const fallback = await until(() => doc.querySelector('[role=dialog]'), 'the dialog');
    assert.match(fallback.textContent, /jo\.bloggs@example\.org/);
    byKey('px-send').click();
    await until(() => /Read it\./.test(byKey('as-log').textContent), 'read');
    const sent = JSON.stringify(gateway.requests.at(-1).body);
    assert.match(sent, /\(£\) 850\.00/);
    assert.ok(!sent.includes('jo.bloggs@example.org'), 'the email redacted');
  } finally {
    pageText = 'Tenancy\nMonthly rent (£) 850.00';
    showFails = false;
    byKey('as-close')?.click();
    await until(() => !byKey('as-pane'), 'closed');
  }
});

test('a request from the tab: drawn by its words for a template; exactly one let in already isn’t asked about again', async () => {
  const { lookPresenter } = await import('../../extension/sidebar/look.js');
  const { prepare, review } = await import('../../extension/lib/ai/boundary.js');
  const { effectiveSettings } = await import('../../extension/lib/privacy-detect.js');
  const text = 'Client\nName\tSophie Harrison\nEmail\tsophie@example.org\nNotes about Sophie Harrison';
  const state = () => prepare({ purpose: 'profile', title: 't', parts: [{ id: 'meta', label: 'Page', kind: 'text', text: 'Title: Client' }, { id: 'html', label: 'Reduced page HTML', kind: 'html', text: '<td>Sophie Harrison</td><td>sophie@example.org</td><p>Notes about Sophie Harrison</p>' }], compose: () => [] },
    { known: [{ category: 'person_name', text: 'Sophie Harrison' }, { category: 'email', text: 'sophie@example.org' }], patterns: [], modelSpans: {}, settings: effectiveSettings({}), identifierTypes: {}, model: { ready: true } });
  const approved = new Set();
  const asked = [];
  const present = lookPresenter({ tab: { id: page.id, url: page.url }, page: text, ask: async (p) => { asked.push(p); return true; }, context: ctx, match: true, approved });
  const dialog = async () => { throw new Error('no dialog'); };
  assert.equal(await present(state(), { review, dialog }), true);
  const shown = toPage.findLast((m) => m.type === 'powerloader:previewShow');
  const at = (v, from = 0) => text.indexOf(v, from);
  assert.deepEqual(shown.spans.map((x) => [x.start, x.end, x.label]), [
    [at('Sophie Harrison'), at('Sophie Harrison') + 15, 'Name 1'], [at('sophie@'), at('sophie@') + 18, 'Email 2'], [at('Sophie Harrison', 20), at('Sophie Harrison', 20) + 15, 'Name 1'],
  ], 'each value wherever its words are on the page');
  assert.equal(asked.length, 1);
  // The same request again, exactly: let in without asking.
  assert.equal(await present(state(), { review, dialog }), true);
  assert.equal(asked.length, 1, 'not asked twice');
  // Something else in it: asked.
  const other = state();
  other.over[review(other).parts[1].findings[0].key] = false;
  await present(other, { review, dialog });
  assert.equal(asked.length, 2);
});

test('a template request on a page just let in, unchanged: the person’s choices carried over, not asked again', async () => {
  const { lookPresenter } = await import('../../extension/sidebar/look.js');
  const { prepare, review } = await import('../../extension/lib/ai/boundary.js');
  const { effectiveSettings } = await import('../../extension/lib/privacy-detect.js');
  const text = 'Client\nName\tSophie Harrison\nCase type\tTenancy sustainment\nAllocated worker\tB. Officer';
  const context = (extra = []) => ({ known: [{ category: 'person_name', text: 'Sophie Harrison' }, ...extra], patterns: [], modelSpans: {}, settings: effectiveSettings({}), identifierTypes: {}, model: { ready: true } });
  const pages = new Map();
  const approved = new Set();
  const asked = [];
  const tab = { id: page.id, url: page.url };
  const dialog = async () => { throw new Error('no dialog'); };
  // The look: the person redacts the worker's name on the page, then sends it.
  const look = prepare({ purpose: 'assistant-look', title: 't', parts: [{ id: 'page', label: 'p', kind: 'text', text: `The page at x\n\n${text}` }], compose: () => [] }, context());
  const showLook = lookPresenter({ tab, page: text, ask: async (p) => { asked.push(p); p.look.state.extra.push({ text: 'B. Officer', category: 'person_name' }); return true; }, context: ctx, approved, pages });
  assert.equal(await showLook(look, { review, dialog }), true);
  // The template request on it: the same choices, nothing new sent as written, so not asked.
  const template = (t = text) => prepare({ purpose: 'profile', title: 't', parts: [{ id: 'meta', label: 'Page', kind: 'text', text: 'Title: Client' }, { id: 'html', label: 'Reduced page HTML', kind: 'html', text: `<td>Sophie Harrison</td><td>Tenancy sustainment</td><td>B. Officer</td>` }], compose: () => [] }, context());
  const showTemplate = (t = text) => lookPresenter({ tab, page: t, ask: async (p) => { asked.push(p); return true; }, context: ctx, match: true, approved, pages });
  const st = template();
  assert.equal(await showTemplate()(st, { review, dialog }), true);
  assert.equal(asked.length, 1, 'not asked twice for the same page');
  const sent = review(st).parts[1].sent;
  assert.doesNotMatch(sent, /B\. Officer|Sophie Harrison/, 'what the person redacted on the page is redacted here too');
  // The page changed since: asked.
  await showTemplate(`${text}\nPriority\tHigh`)(template(), { review, dialog });
  assert.equal(asked.length, 2);
});

test('a question with several answers: GOV.UK checkboxes, Something else opening a box; then Check the flow, opening the Flow builder', async () => {
  gateway = scriptedGateway([
    { calls: [{ name: 'ask_user', args: { question: 'Which teams get the referral?', options: ['Money advice', 'Tenancy sustainment'], multiple: true } }], usage: { input: 23456, output: 100 } },
    { text: 'Done for now.\n\n- **Two** pages made' },
  ]);
  (await until(() => byKey('proc-assistant'), 'offered')).click();
  await startSent();
  await until(() => byKey('as-option-other'), 'the question');
  assert.deepEqual(all('[data-key="as-pending"] input').map((i) => i.type), ['checkbox', 'checkbox', 'checkbox']);
  assert.match(byKey('as-pending').textContent, /Select all that apply\./);
  assert.equal(byKey('as-other'), null, 'no box until Something else is ticked');
  byKey('as-option-1').click();
  byKey('as-option-other').click();
  const box = await until(() => byKey('as-other'), 'the box under Something else');
  assert.equal(box.localName, 'textarea', 'a long answer wraps');
  assert.equal(byKey('as-option-other').getAttribute('aria-expanded'), 'true');
  byKey('as-answer-send').click();
  assert.ok(byKey('as-pending'), 'not sent with the box empty');
  type(box, 'And the area team');
  byKey('as-answer-send').click();
  assert.equal(byKey('as-check'), null, 'not while the person is asked');
  await until(() => byKey('as-check'), 'Check the flow, once the turn has ended');
  assert.match(lastBody(1), /The person chose “Tenancy sustainment”, and answered: And the area team/);
  // The assistant's words as Markdown, as text nodes.
  assert.equal(byKey('as-log').querySelector('.as-md li b')?.textContent, 'Two');
  assert.match(byKey('as-check-flow').textContent, /In the flow builder, at the first page its checks name: /);
  assert.equal(byKey('as-check').textContent, 'Check the flow', 'the page’s name is beside the button, not on it');
  // How long the conversation is, as the AI measured it.
  // A ring beside Close: its share of the limit where old page reads are trimmed (200,000 tokens by default).
  assert.match(byKey('as-size').getAttribute('aria-label'), /^This conversation is about \d{2},000 tokens long, (\d+)% of 200,000\.$/);
  assert.equal(byKey('as-size').textContent, `${/(\d+)%/.exec(byKey('as-size').getAttribute('aria-label'))[1]}%`);
  byKey('as-check').click();
  await until(() => byKey('fv-tab-manual')?.getAttribute('aria-selected') === 'true' && byKey('fl-back'), 'the page, in the Flow builder');
  byKey('fv-tab-assistant').click();
  await until(() => byKey('as-close'), 'the conversation again');
  byKey('as-close').click();
  await until(() => !byKey('as-pane'), 'closed');
  byKey('fl-back').click();
  await until(() => byKey('proc-panel'), 'the overview');
});

test('a start that can’t go as the settings redact it (the privacy model required, not ready) is shown; cancelled, nothing is sent', async () => {
  gateway = scriptedGateway([{ text: 'never' }]);
  await setSettings({ toolCalling: { baseUrl: AI.baseUrl, model: AI.model, api: AI.api, ok: true, at: '2026-12-04T09:00:00.000Z' } });
  const policy = await getPolicy();
  policy.values.privacyModel.required = true;
  try {
    (await until(() => byKey('proc-assistant'), 'offered')).click();
    const dlg = await until(() => doc.querySelector('[role=dialog]'), 'the start preview');
    assert.match(dlg.textContent, /privacy model isn’t ready/);
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click();
    await until(() => !byKey('as-pane'), 'closed');
    assert.equal(gateway.requests.length, 0);
    assert.equal(doc.activeElement, byKey('proc-assistant'), 'focus back on the button');
  } finally { policy.values.privacyModel.required = false; }
});

test('Assistant’s notes on the Procedures tab: read, edited (checked for personal data), deleted', async () => {
  tabNamed('Northshire Handbook').click();
  await until(() => byKey('as-notes'), 'the notes');
  assert.match(byKey('as-notes').textContent, /Assistant’s notes · 1/);
  assert.match(byKey('as-notes').textContent, /A case is at \/demo\/cm\/case-\{id\}\.html/);
  byKey('as-note-edit-/memory/systems/cm.md').click();
  const box = await until(() => byKey('as-note-text'), 'the editor');
  assert.equal(doc.activeElement, box);
  type(box, 'The tenant’s NI number is QQ 12 34 56 C');
  byKey('as-note-save').click();
  await until(() => /personal data in the note/.test(doc.getElementById('announce')?.textContent || ''), 'refused');
  assert.match(local.assistantNotes['/memory/systems/cm.md'], /A case is at/);
  type(byKey('as-note-text'), '# Case management\n\nCases are at /demo/cm/case-{id}.html.');
  byKey('as-note-save').click();
  await until(() => /Cases are at/.test(local.assistantNotes['/memory/systems/cm.md'] || ''), 'saved');
  await until(() => byKey('as-note-delete-/memory/systems/cm.md'), 'drawn again');
  byKey('as-note-delete-/memory/systems/cm.md').click();
  const dlg = await until(() => doc.querySelector('[role=dialog]'), 'confirm');
  [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Delete note').click();
  await until(() => !local.assistantNotes['/memory/systems/cm.md'], 'deleted');
  await until(() => /Assistant’s notes · 0/.test(byKey('as-notes').textContent), 'none');
});

test('✦ Make a flow from this procedure: drafted, opened, and the assistant started on it at once', async () => {
  await setSettings({ toolCalling: { baseUrl: AI.baseUrl, model: AI.model, api: AI.api, ok: true, at: '2026-12-04T09:00:00.000Z' } });
  gateway = scriptedGateway([{ text: 'Step 1 is on Case Manager. Where is it?' }]);
  tabNamed('Northshire Handbook').click();
  (await until(() => byKey('proc-open-library-change-of-circumstances'), 'the procedure')).click();
  const make = await until(() => byKey('proc-make'), 'its view');
  assert.equal(make.disabled, false);
  assert.equal(byKey('proc-make-by-rule'), null, 'no other way while the assistant is offered');
  make.click();
  // The start, sent without a preview; then the conversation, on the flow just made.
  assert.match(await startSent(), /# Change of circumstances/);
  await until(() => /Step 1 is on Case Manager/.test(byKey('as-log')?.textContent || ''), 'the assistant’s first message');
  const made = local.flows.find((f) => f.procedure?.id === 'change-of-circumstances');
  assert.ok(made && byKey('as-pane'), 'the new flow, open, with the assistant');
  assert.equal(byKey('fv-tab-assistant').getAttribute('aria-selected'), 'true', 'the assistant is the tab in view');
  byKey('fv-tab-manual').click();
  await until(() => byKey('proc-panel'), 'the procedure’s panel, by hand');
  byKey('fv-tab-assistant').click();
  (await until(() => byKey('as-close'), 'the conversation again')).click();
  await until(() => byKey('fv-tab-manual')?.getAttribute('aria-selected') === 'true', 'closed: Build by hand in view');
  await until(() => !byKey('as-pane'), 'closed');
  await browser.storage.local.set({ flows: local.flows.filter((f) => f !== made) });
});

test('✦ Make a flow from this procedure says why when the assistant isn’t offered, and drafts without it', async () => {
  tabNamed('Northshire Handbook').click();
  (await until(() => byKey('proc-open-library-change-of-circumstances'), 'the procedure')).click();
  await setSettings({ toolCalling: { baseUrl: AI.baseUrl, model: AI.model, api: AI.api, ok: false, why: 'The model answered without calling the tool.', at: '2026-12-04T09:00:00.000Z' } });
  await until(() => byKey('proc-make')?.disabled, 'not offered');
  assert.match(byKey('proc-make-why').textContent, /^Your model didn’t use tools when its connection was tested \(The model answered without calling the tool\)\. Open Settings, or make the draft without the assistant\.$/);
  const policy = await getPolicy();
  policy.values.gateway.assistant = false;
  await setSettings({ toolCalling: undefined });
  await until(() => /^Your organisation has turned off the assistant\. You can make the draft without the assistant\.$/.test(byKey('proc-make-why')?.textContent || ''), 'turned off');
  assert.equal(byKey('proc-make-settings'), null, 'nothing to change in Settings');
  delete policy.values.gateway.assistant;
  byKey('proc-make-by-rule').click();
  await until(() => byKey('proc-panel') && doc.activeElement === byKey('proc-panel-title'), 'the flow, at its panel');
  assert.equal(byKey('as-pane'), null, 'no assistant');
});

// New flow's steps (extension/sidebar/start-flow.js), from the list of flows.
async function newFlow() {
  (await until(() => tabNamed('Flows'), 'the sidebar')).click();
  const away = await until(() => byKey('fl-back-list') || byKey('fl-start-cancel') || byKey('fl-new'), 'a flow, the steps or the list');
  if (away !== byKey('fl-new')) away.click();
  (await until(() => byKey('fl-new'), 'the list')).click();
  await until(() => byKey('fl-start'), 'the first step');
}
const gatewayJson = (reply) => ({ json: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }] } });

test('New flow, step 1: the library’s procedures by source and its forms, to pick without searching; a procedure picked, the assistant starts on it', async () => {
  await setSettings({ toolCalling: { baseUrl: AI.baseUrl, model: AI.model, api: AI.api, ok: true, at: '2026-12-04T09:00:00.000Z' } });
  gateway = scriptedGateway([{ text: 'Step 1 is on Case Manager. Where is it?' }]);
  await newFlow();
  assert.equal(byKey('fl-start-title').textContent, 'Step 1 of 3: Start from your library?');
  assert.equal(doc.activeElement, byKey('fl-start-title'));
  assert.equal(byKey('fl-start-step-library').getAttribute('aria-current'), 'step');
  assert.match(byKey('fl-start-step-describe').textContent, /Step 3 of 3, to come/);
  assert.equal(byKey('fl-start-skip').textContent, 'Continue without a procedure');
  assert.equal(byKey('fl-start-procedures').open, false, 'folded until opened');
  assert.equal(byKey('fl-start-forms').open, false);
  assert.match(byKey('fl-start-procedures').querySelector('summary').textContent, /Written procedures3/);
  assert.match(byKey('fl-start-group-northshire-handbook').textContent, /^Northshire Handbook3 procedures/);
  assert.equal(byKey('fl-start-pager-group-northshire-handbook'), null, 'one page');
  const use = byKey('fl-start-use-library-change-of-circumstances');
  assert.equal(use.textContent, '✦ Use this', 'it starts the assistant');
  assert.ok(use.classList.contains('magic'));
  assert.ok(byKey('fl-start-form-dhp'), 'the library’s forms too');
  assert.ok(byKey('fl-start-proc-library-rent-support-review'), 'every procedure listed, with no search');
  assert.equal(byKey('fl-start-filter'), null, 'too few to need narrowing');
  byKey('fl-start-use-library-change-of-circumstances').click();
  assert.match(await startSent(), /# Change of circumstances/);
  await until(() => /Step 1 is on Case Manager/.test(byKey('as-log')?.textContent || ''), 'the assistant’s first message');
  const made = local.flows.find((f) => f.procedure?.id === 'change-of-circumstances');
  assert.ok(made && made.procedure.from === 'library');
  byKey('as-close').click();
  await until(() => !byKey('as-pane'), 'closed');
  await browser.storage.local.set({ flows: local.flows.filter((f) => f !== made) });
});

test('New flow, step 1: more than five procedures shown five at a time, Previous and Next', async () => {
  const imported = Array.from({ length: 7 }, (_, i) => ({ id: `imp-${i}`, doc: { ...RSR, id: `imp-${i}`, name: `Imported ${i + 1}` }, file: `imp-${i}.json`, importedAt: '2026-12-04T09:00:00.000Z' }));
  await browser.storage.local.set({ procedures: imported });
  await newFlow();
  const group = await until(() => byKey('fl-start-group-imported'), 'the imported ones');
  const names = () => [...group.querySelectorAll('li > b')].map((b) => b.textContent);
  assert.deepEqual(names(), ['Imported 1', 'Imported 2', 'Imported 3', 'Imported 4', 'Imported 5']);
  assert.equal(byKey('fl-start-page-group-imported').textContent, '1–5 of 7');
  assert.equal(byKey('fl-start-prev-group-imported').disabled, true);
  byKey('fl-start-procedures').open = true;
  byKey('fl-start-next-group-imported').click();
  await until(() => names()[0] === 'Imported 6', 'the next page');
  assert.deepEqual(names(), ['Imported 6', 'Imported 7']);
  assert.equal(byKey('fl-start-next-group-imported').disabled, true);
  assert.equal(doc.activeElement, byKey('fl-start-page-group-imported'), 'focus on where it is now');
  assert.equal(byKey('fl-start-procedures').open, true, 'kept open');
  byKey('fl-start-cancel').click();
  await browser.storage.local.remove('procedures');
  delete local.procedures;
});

test('New flow with a case open: the case is closed first, before any step', async () => {
  (await until(() => tabNamed('Flows'), 'the sidebar')).click();
  await browser.storage.local.set({ case: { id: 'c1', flowId: drafted.id, started: '2026-12-04T10:00:00.000Z', clips: [], forms: [], log: [] } });
  await until(() => ctx().data.case, 'the case open');
  (await until(() => byKey('fl-new'), 'the list')).click();
  const dialog = await until(() => doc.querySelector('[role=dialog]'), 'asked first');
  assert.match(dialog.textContent, /Close the open case first/);
  assert.equal(byKey('fl-start'), null, 'no step yet');
  byKey('fl-new-keep').click();
  await until(() => !doc.querySelector('[role=dialog]'), 'kept');
  assert.equal(byKey('fl-start'), null);
  // Discard it…: the case's own Discard dialog, and once it is discarded, the first step.
  const { act } = ctx();
  const discard = act.discard;
  const asked = [];
  act.discard = (opts) => { asked.push(opts); };
  byKey('fl-new').click();
  (await until(() => byKey('fl-new-discard'), 'asked again')).click();
  act.discard = discard;
  assert.equal(asked.length, 1, 'Discard asks first, as it does in Casework');
  await browser.storage.local.remove('case');
  delete local.case;
  await until(() => !ctx().data.case, 'the case gone');
  await asked[0].then();
  await until(() => byKey('fl-start'), 'then the first step');
  byKey('fl-start-cancel').click();
});

test('New flow, skipped to the name, ✦ described: the steps drafted, previewed first and checked before use; the assistant starts on them', async () => {
  const description = 'Read the arrears from the Harbour Homes rent account. Check they are under £2,000. Then fill the DHP form.';
  const reply = {
    summary: 'Help with rent arrears',
    systems: [{ id: 'hh', name: 'Harbour Homes' }],
    values: [{ id: 'rentArrears', name: 'Rent arrears', type: 'money' }],
    steps: [
      { id: 's1', kind: 'read', text: 'Read the arrears from the rent account.', system: 'hh', reads: ['rentArrears'] },
      { id: 's2', kind: 'check', text: 'Check the arrears are under £2,000.', check: { value: 'rentArrears', below: 2000 } },
      { id: 's3', kind: 'fill', text: 'Fill the DHP form.', fills: ['rentArrears'] },
    ],
    notes: 'The DHP form’s system isn’t named.',
  };
  gateway = scriptedGateway([gatewayJson({ steps: [{ id: 's1', kind: 'read', text: 'Read it.', reads: ['missing'] }] }), gatewayJson(reply), { text: 'Where is Harbour Homes?' }]);
  await newFlow();
  byKey('fl-start-skip').click();
  await until(() => byKey('fl-start-title')?.textContent === 'Step 2 of 3: Name the flow', 'the name');
  assert.equal(doc.activeElement, byKey('fl-start-name'));
  assert.equal(byKey('fl-start-skip'), null);
  assert.equal(byKey('fl-start-done-library').textContent, 'None');
  assert.equal(byKey('fl-start-describe-go').disabled, true, 'named first');
  type(byKey('fl-start-name'), 'Arrears help');
  await until(() => !byKey('fl-start-describe-go').disabled, 'named');
  byKey('fl-start-describe-go').click();
  await until(() => byKey('fl-start-title')?.textContent === 'Step 3 of 3: ✦ Describe it to the assistant', 'the description');
  assert.equal(byKey('fl-start-done-name').textContent, 'Arrears help');
  assert.doesNotMatch(byKey('fl-start-step-describe').textContent + byKey('fl-start-step-name').textContent, /procedure/i, 'the person asked for a flow');
  assert.equal(byKey('fl-start-send').disabled, true, 'nothing to send yet');
  type(byKey('fl-start-describe'), description);
  await until(() => !byKey('fl-start-send').disabled, 'ready');
  // An answer that can't be used: nothing is made, and it says why.
  byKey('fl-start-send').click();
  const preview = await sendPreview('the description');
  assert.match(preview.textContent, /Draft the flow’s steps from your description/);
  assert.match(preview.textContent, /Your description of the work/);
  await until(() => byKey('fl-start-errors'), 'the errors');
  byKey('fl-start-review-edit').click();
  await until(() => !doc.querySelector('[role=dialog]') && doc.activeElement === byKey('fl-start-describe'), 'back to the description');
  assert.equal(byKey('fl-start-describe').value, description, 'kept');
  assert.ok(!local.flows.some((f) => f.name === 'Arrears help'), 'nothing made');
  // Again: steps, shown before anything is made.
  byKey('fl-start-send').click();
  await sendPreview('the description again');
  await until(() => byKey('fl-start-steps'), 'the steps to check');
  assert.match(byKey('fl-start-steps').textContent, /Read the arrears from the rent account/);
  // Visualised in the dialog, a button for each step; the steps as text a switch away, which redraws the dialog.
  assert.ok(byKey('fl-start-steps').querySelector('[data-key^="vis-node-proc-review-"]'), 'the steps as a graph');
  byKey('vw-review-tab-text').click();
  await until(() => byKey('fl-start-steps') && !byKey('fl-start-steps').querySelector('.vis'), 'the steps as text');
  assert.match(byKey('fl-start-steps').textContent, /Read the arrears from the rent account/);
  byKey('vw-review-tab-visualise').click();
  await until(() => byKey('fl-start-steps')?.querySelector('.vis'), 'visualised again');
  assert.match(byKey('fl-start-notes').textContent, /The DHP form’s system isn’t named/);
  byKey('fl-start-review-use').click();
  assert.match(await startSent(), /Arrears help/);
  await until(() => /Where is Harbour Homes\?/.test(byKey('as-log')?.textContent || ''), 'the assistant’s first message');
  assert.match(byKey('as-about').textContent, /build a flow from the steps from your description/);
  const made = local.flows.find((f) => f.name === 'Arrears help');
  assert.equal(made.procedure.from, 'described');
  assert.equal(made.procedure.id, 'described-arrears-help');
  assert.equal(made.guidance, description, 'the guidance is the person’s own words');
  byKey('as-close').click();
  await until(() => !byKey('as-pane'), 'closed');
  byKey('fv-tab-manual')?.click();
  await until(() => byKey('proc-save-described'), 'the steps can be saved as a procedure file');
  assert.equal(byKey('proc-panel-title').textContent, 'Steps from your description');
  await browser.storage.local.set({ flows: local.flows.filter((f) => f !== made) });
});

test('New flow, Change and Cancel; built manually: an empty flow with the name typed, as before', async () => {
  await newFlow();
  byKey('fl-start-skip').click();
  await until(() => byKey('fl-start-change-library'), 'the name, with step 1 done');
  byKey('fl-start-change-library').click();
  await until(() => byKey('fl-start-title')?.textContent === 'Step 1 of 3: Start from your library?' && doc.activeElement === byKey('fl-start-title'), 'back');
  byKey('fl-start-cancel').click();
  await until(() => byKey('fl-new') && doc.activeElement === byKey('fl-new'), 'the list again');
  await newFlow();
  byKey('fl-start-skip').click();
  type(await until(() => byKey('fl-start-name'), 'the name'), 'Manual');
  byKey('fl-start-manual').click();
  await until(() => byKey('fl-name')?.value === 'Manual', 'the new flow, named');
  const made = local.flows.find((f) => f.name === 'Manual');
  assert.ok(made && !made.procedure);
  await browser.storage.local.set({ flows: local.flows.filter((f) => f !== made) });
});

test('New flow, step 1: a library form, copied with its templates, as Make a flow from a library form did', async () => {
  await newFlow();
  byKey('fl-start-use-form-dhp').click();
  await until(() => byKey('fl-name') && local.flows.some((f) => f.name === 'Discretionary housing payment'), 'the flow, open');
  const made = local.flows.find((f) => f.name === 'Discretionary housing payment');
  assert.ok(made.pages.some((p) => p.role === 'output' && p.draft), 'the form, with its template');
  assert.equal(byKey('fl-lib-form'), null, 'no other place to do it');
  await browser.storage.local.set({ flows: local.flows.filter((f) => f !== made) });
});
