// The real-time privacy filter: what a page's text becomes (lib/page-filter.js), the in-page script that covers
// and rewrites it (lib/filter-page.js), and Power Loader's own reading, which still gets what the site wrote.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { buildDoc, fakeValue, filterBatch, filterSettings, newSession, placeholder } from '../../extension/lib/page-filter.js';
import { effectiveSettings } from '../../extension/lib/privacy-detect.js';
import { eventually } from '../tools/test-time.mjs';

const settings = effectiveSettings({}, {});
const run = (segments, more = {}) => {
  const doc = buildDoc(segments);
  return { doc, ...filterBatch(segments, doc, { settings, session: newSession('salt'), ...more }) };
};
const span = (doc, word, label, score = 0.95) => ({ start: doc.text.indexOf(word), end: doc.text.indexOf(word) + word.length, label, score });

test('settings: off by default, placeholders, links kept', () => {
  assert.deepEqual(filterSettings(undefined), { on: false, show: 'placeholder', preserveLinks: true });
  assert.deepEqual(filterSettings({ privacyFilter: { on: true, show: 'fake', preserveLinks: false } }), { on: true, show: 'fake', preserveLinks: false });
  assert.equal(filterSettings({ privacyFilter: { on: 'yes' } }).on, false);
});

test('one text for the detectors: pieces of a line join, blocks and attributes break', () => {
  const { text, parts } = buildDoc([{ k: 't', t: 'Name:', j: '\n' }, { k: 't', t: 'Maria', j: ' ' }, { k: 't', t: 'Kowalska', j: ' ' }, { k: 'l', t: '/c/1' }, { k: 'a', t: 'Call Maria' }, { k: 't', t: 'Next', j: '\n' }]);
  assert.equal(text, 'Name: Maria Kowalska\nCall Maria\nNext');
  assert.deepEqual(parts.map((p) => p.i), [0, 1, 2, 4, 5]);
});

test('placeholders: patterns and the model’s spans, numbered by value', () => {
  const segments = [{ k: 't', t: 'Client', j: '\n' }, { k: 't', t: 'Maria', j: '\n' }, { k: 't', t: 'Kowalska', j: ' ' }, { k: 't', t: 'NI number QQ 12 34 56 C, phone 07700 900123', j: '\n' }, { k: 't', t: 'Maria Kowalska called', j: '\n' }];
  const doc = buildDoc(segments);
  const first = doc.text.indexOf('Maria Kowalska');
  const again = doc.text.lastIndexOf('Maria Kowalska');
  const modelSpans = [{ start: first, end: first + 14, label: 'private_person', score: 0.97 }, { start: again, end: again + 14, label: 'private_person', score: 0.97 }];
  const { out, found } = filterBatch(segments, doc, { settings, modelSpans, session: newSession() });
  // A name that runs across two pieces of the page is written once, in the first.
  assert.deepEqual(out, [null, '[Name 1]', '', 'NI number [NI number 1], phone [Phone 1]', '[Name 1] called']);
  assert.equal(found, 4);
});

test('a value found once is found again where it stands alone, for the session', () => {
  const session = newSession();
  const a = [{ k: 't', t: 'Tenant: Maria Kowalska', j: '\n' }];
  const docA = buildDoc(a);
  filterBatch(a, docA, { settings, session, modelSpans: [span(docA, 'Maria Kowalska', 'private_person')] });
  const b = [{ k: 't', t: 'Maria Kowalska', j: '\n' }, { k: 't', t: 'Piotr Nowak', j: '\n' }];
  assert.deepEqual(filterBatch(b, buildDoc(b), { settings, session }).out, ['[Name 1]', null]);
});

test('findings below the threshold, and kinds that are off, are shown as they are', () => {
  const segments = [{ k: 't', t: 'Seen 03/03/2026 by Jordan', j: '\n' }];
  const doc = buildDoc(segments);
  assert.deepEqual(filterBatch(segments, doc, { settings, session: newSession(), modelSpans: [span(doc, 'Jordan', 'private_person', 0.4)] }).out, [null]);
  const dates = effectiveSettings({ groups: { dates: true } }, {});
  assert.deepEqual(filterBatch(segments, doc, { settings: dates, session: newSession() }).out, ['Seen [Date 1] by Jordan']);
});

test('a box on a form is never rewritten: it is only said to hold something', () => {
  const { out } = run([{ k: 'f', t: 'QQ123456C' }, { k: 'f', t: 'Housing' }]);
  assert.deepEqual(out, [true, null]);
});

test('links: only values already found, and what the patterns find, are taken out, encoded or not', () => {
  const segments = [{ k: 't', t: 'Maria Kowalska', j: '\n' }, { k: 'l', t: '/clients?name=Maria%20Kowalska&ni=QQ123456C' }, { k: 'l', t: '/help/contact' }, { k: 'l', t: 'Maria Kowalska' }];
  const doc = buildDoc(segments);
  const { out } = filterBatch(segments, doc, { settings, session: newSession(), modelSpans: [span(doc, 'Maria Kowalska', 'private_person')] });
  assert.deepEqual(out, ['[Name 1]', '/clients?name=%5BName%201%5D&ni=[NI number 1]', null, '[Name 1]']);
});

test('made-up details: the same every time, in the same shape, never the real value', () => {
  const f = (category, text) => fakeValue({ category, text }, 's1');
  assert.equal(f('nino', 'AB 12 34 56 C'), f('nino', 'ab123456c').toUpperCase().replace(/^(..)(..)(..)(..)(.)$/, '$1 $2 $3 $4 $5'));
  assert.match(f('nino', 'AB 12 34 56 C'), /^QQ \d\d \d\d \d\d [A-D]$/);
  assert.match(f('postcode', 'NS1 4AB'), /^[A-Z]{2}\d \d[A-Z]{2}$/);
  assert.match(f('phone', '07700 900123'), /^07\d{3} \d{6}$/);
  assert.match(f('email', 'maria@kowalska.example'), /^[a-z]+\.[a-z]+@example\.com$/);
  assert.match(f('date_of_birth', '02/11/1984'), /^\d\d\/\d\d\/\d{4}$/);
  assert.match(f('date', '2 November 1984'), /^\d{1,2} [A-Z][a-z]+ \d{4}$/);
  assert.match(f('date', '1984-11-02'), /^\d{4}-\d\d-\d\d$/);
  assert.equal(f('date', 'the second of May'), null);
  assert.match(f('address', 'Flat 3, 12 Mill Lane, Northtown'), /^\d+ [A-Za-z ]+, [A-Za-z ]+$/);
  for (const [c, t] of [['nino', 'AB123456C'], ['date_of_birth', '02/11/1984'], ['person_name', 'Maria Kowalska'], ['phone', '07700 900123']]) {
    assert.notEqual(f(c, t), t);
    assert.equal(f(c, t), f(c, t));
    assert.notEqual(f(c, t), fakeValue({ category: c, text: t }, 's2'), 'another session, another made-up value');
  }
  // The same person everywhere: the whole name, the first name alone and the surname with a title.
  const [first, last] = f('person_name', 'Maria Kowalska').split(' ');
  assert.equal(f('first_name', 'Maria'), first);
  assert.equal(f('person_name', 'Mrs Kowalska'), `Mrs ${last}`);
  assert.equal(f('person_name', 'MARIA KOWALSKA'), `${first} ${last}`.toUpperCase());
  const { out } = run([{ k: 't', t: 'NI QQ123456C', j: '\n' }], { show: 'fake' });
  assert.match(out[0], /^NI QQ\d{6}[A-D]$/);
  assert.equal(placeholder({ category: 'date', text: 'someday' }, newSession()), '[Date 1]');
});

// ------------------------------------------------------------------ in the page

const script = readFileSync(new URL('../../extension/lib/filter-page.js', import.meta.url), 'utf8');
const windows = [];
after(() => windows.forEach((w) => w.close()));

// The page with the filter's script, answered as the sidebar would with the library above (no model).
function page(html, { filter = { on: true }, reply = null, url = 'https://records.example.gov.uk/client/7' } = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  windows.push(w);
  const state = { settings: { privacyFilter: filter }, asked: [], changed: [], session: newSession('t'), reply };
  w.browser = {
    storage: { local: { get: async () => ({ settings: state.settings }) }, onChanged: { addListener: (fn) => state.changed.push(fn) } },
    runtime: {
      onMessage: { addListener: (fn) => { state.wake = fn; } },
      sendMessage: async (msg) => {
        state.asked.push(msg);
        if (state.reply) return state.reply(msg);
        const f = filterSettings(state.settings);
        return { out: filterBatch(msg.segments, buildDoc(msg.segments), { settings, show: f.show, session: state.session }).out };
      },
    },
  };
  w.eval(script);
  return { w, doc: w.document, state, set: (privacyFilter) => { state.settings = { privacyFilter }; state.changed.forEach((fn) => fn({ settings: { newValue: state.settings } }, 'local')); } };
}

const HTML = `<!doctype html><html><head><title>Maria: QQ123456C</title></head><body>
<h1>Client QQ123456C</h1>
<p id="p">Phone <b>07700 900123</b>, email maria@example.org.</p>
<a id="a" href="/clients/QQ123456C/notes" title="Notes for QQ123456C" data-ref="QQ123456C">Notes</a>
<form><input id="ni" value="QQ123456C"><input id="team" value="Housing"><input id="hid" type="hidden" value="QQ123456C">
<select id="s"><option>QQ123456C</option></select><textarea id="ta">Call 07700 900123</textarea></form>
<script>var ni = "QQ123456C";</script></body></html>`;

test('in the page: covered at once, then shown with placeholders; scripts and hidden values untouched', async () => {
  const { doc, state } = page(HTML);
  // Before anything is asked of the sidebar, the text is covered.
  assert.equal(doc.querySelector('h1').textContent, '▒▒▒▒▒▒ ▒▒▒▒▒▒▒▒▒');
  assert.equal(doc.title, '▒▒▒▒▒▒ ▒▒▒▒▒▒▒▒▒');
  assert.equal(doc.querySelector('#a').getAttribute('title'), '▒▒▒▒▒ ▒▒▒ ▒▒▒▒▒▒▒▒▒');
  await eventually(() => assert.equal(doc.querySelector('h1').textContent, 'Client [NI number 1]'));
  await eventually(() => assert.ok(doc.querySelector('#team').hasAttribute('data-powerloader-clear')));
  assert.equal(doc.title, 'Maria: [NI number 1]');
  assert.equal(doc.querySelector('#p').textContent, 'Phone [Phone 1], email [Email 1].');
  assert.equal(doc.querySelector('#a').getAttribute('title'), 'Notes for [NI number 1]');
  // Links kept: the address and the data attribute are as the site wrote them.
  assert.equal(doc.querySelector('#a').getAttribute('href'), '/clients/QQ123456C/notes');
  assert.equal(doc.querySelector('#a').getAttribute('data-ref'), 'QQ123456C');
  assert.match(doc.querySelector('script').textContent, /QQ123456C/);
  // Form boxes keep their values: the one holding an NI number stays covered, the other is uncovered.
  assert.equal(doc.querySelector('#ni').value, 'QQ123456C');
  assert.equal(doc.querySelector('#hid').value, 'QQ123456C');
  assert.equal(doc.querySelector('#ta').value, 'Call 07700 900123');
  assert.ok(!doc.querySelector('#ni').hasAttribute('data-powerloader-clear'));
  assert.ok(!doc.querySelector('#ta').hasAttribute('data-powerloader-clear'));
  assert.ok(doc.querySelector('#team').hasAttribute('data-powerloader-clear'));
  // An option with no value of its own still sends what the site wrote.
  assert.equal(doc.querySelector('option').textContent, '[NI number 1]');
  assert.equal(doc.querySelector('#s').value, 'QQ123456C');
  assert.ok(state.asked.every((m) => m.type === 'powerloader:filter' && !JSON.stringify(m.segments).includes('var ni')));
});

test('in the page: with links not kept, addresses and data attributes are filtered too, form values never', async () => {
  const { doc } = page(HTML, { filter: { on: true, preserveLinks: false } });
  await eventually(() => assert.equal(doc.querySelector('#a').getAttribute('href'), '/clients/[NI number 1]/notes'));
  assert.equal(doc.querySelector('#a').getAttribute('data-ref'), '[NI number 1]');
  assert.equal(doc.querySelector('#hid').value, 'QQ123456C');
  assert.equal(doc.querySelector('#ni').value, 'QQ123456C');
});

test('in the page: made-up details, and a change of setting filters the page again from what the site wrote', async () => {
  const { doc, set } = page(HTML, { filter: { on: true, show: 'fake' } });
  const made = await eventually(() => {
    const h1 = doc.querySelector('h1').textContent;
    assert.match(h1, /^Client QQ\d{6}[A-D]$/);
    return h1;
  });
  assert.notEqual(made, 'Client QQ123456C');
  set({ on: true, show: 'placeholder' });
  await eventually(() => assert.equal(doc.querySelector('h1').textContent, 'Client [NI number 1]'));
  set({ on: false });
  await eventually(() => assert.equal(doc.querySelector('h1').textContent, 'Client QQ123456C'));
  assert.equal(doc.title, 'Maria: QQ123456C');
  assert.equal(doc.querySelector('#a').getAttribute('title'), 'Notes for QQ123456C');
  assert.equal(doc.documentElement.getAttribute('data-powerloader-filter'), 'off');
  set({ on: true });
  await eventually(() => assert.equal(doc.querySelector('h1').textContent, 'Client [NI number 1]'));
});

test('in the page: text the page writes later is covered in the same turn, then filtered', async () => {
  const { doc } = page(HTML);
  await eventually(() => assert.equal(doc.querySelector('#p').textContent, 'Phone [Phone 1], email [Email 1].'));
  const p = doc.querySelector('#p');
  p.firstChild.nodeValue = 'Mobile 07700 900999 or ';
  const li = doc.createElement('p');
  li.textContent = 'New NI number QQ654321A';
  doc.body.append(li);
  await Promise.resolve(); // the observer runs before anything could be painted
  assert.equal(li.textContent, '▒▒▒ ▒▒ ▒▒▒▒▒▒ ▒▒▒▒▒▒▒▒▒');
  assert.equal(p.firstChild.nodeValue, '▒▒▒▒▒▒ ▒▒▒▒▒ ▒▒▒▒▒▒ ▒▒ ');
  await eventually(() => {
    assert.equal(li.textContent, 'New NI number [NI number 2]');
    assert.equal(p.firstChild.nodeValue, 'Mobile [Phone 2] or ');
  });
  // Text already read is shown at once when the page writes it again.
  const again = doc.createElement('p');
  again.textContent = 'New NI number QQ654321A';
  doc.body.append(again);
  await Promise.resolve();
  assert.equal(again.textContent, 'New NI number [NI number 2]');
});

test('in the page: a box’s value set by the page, or filled in by Power Loader, is covered', async () => {
  const { doc, w } = page(HTML);
  const team = doc.querySelector('#team');
  await eventually(() => assert.ok(team.hasAttribute('data-powerloader-clear')));
  team.value = 'QQ111111A';
  await eventually(() => assert.ok(!team.hasAttribute('data-powerloader-clear'), 'covered once the page put an NI number in it'));
  team.value = 'Benefits';
  team.dispatchEvent(new w.Event('input', { bubbles: true }));
  await eventually(() => assert.ok(team.hasAttribute('data-powerloader-clear'), 'uncovered when it holds nothing personal'));
  assert.equal(team.value, 'Benefits');
});

test('in the page: with no sidebar the text stays covered, until one answers or you show it as it is', async () => {
  let open = false;
  const { doc, state } = page(HTML, { reply: (msg) => (open ? { out: filterBatch(msg.segments, buildDoc(msg.segments), { settings, session: state.session }).out } : undefined) });
  await eventually(() => assert.ok(doc.querySelector('[data-powerloader-filter-ui]'), 'the page says what it is waiting for'));
  assert.equal(doc.querySelector('h1').textContent, '▒▒▒▒▒▒ ▒▒▒▒▒▒▒▒▒');
  open = true;
  state.wake({ type: 'powerloader:filterWake' });
  await eventually(() => assert.equal(doc.querySelector('h1').textContent, 'Client [NI number 1]'));
});

test('in the page: a page the site rules block is shown as it is', async () => {
  const { doc } = page(HTML, { reply: () => ({ skip: 'rules' }) });
  await eventually(() => assert.equal(doc.querySelector('h1').textContent, 'Client QQ123456C'));
  assert.equal(doc.documentElement.getAttribute('data-powerloader-filter'), 'off');
});

test('Power Loader reads what the site wrote, and the page is covered again in the same turn', async () => {
  const { w, doc } = page(HTML);
  await eventually(() => assert.equal(doc.querySelector('#p').textContent, 'Phone [Phone 1], email [Email 1].'));
  const read = w.PowerLoaderFilter.withOriginals(() => ({ h1: doc.querySelector('h1').textContent, title: doc.title, tip: doc.querySelector('#a').title }));
  assert.deepEqual(read, { h1: 'Client QQ123456C', title: 'Maria: QQ123456C', tip: 'Notes for QQ123456C' });
  assert.equal(doc.querySelector('h1').textContent, 'Client [NI number 1]');
  // The in-page agent, with the filter on: a clip gets the real value.
  w.HTMLElement.prototype.getClientRects = function () { return [1]; };
  const listeners = [];
  w.browser.runtime.onMessage.addListener = (fn) => listeners.push(fn);
  for (const f of ['extract.js', 'locators.js', 'capture.js', 'agent.js', 'gather.js']) w.eval(readFileSync(new URL(`../../extension/lib/${f}`, import.meta.url), 'utf8'));
  const ask = (msg) => { for (const fn of listeners) { const out = fn(msg); if (out !== undefined) return out; } return undefined; };
  const { text } = await ask({ type: 'powerloader:pageText', atUrl: w.location.href });
  assert.match(text, /Client QQ123456C/);
  assert.match(text, /07700 900123/);
  assert.match(text, /maria@example\.org/);
  assert.equal(doc.querySelector('h1').textContent, 'Client [NI number 1]');
  await eventually(() => assert.equal(doc.querySelector('#p').textContent, 'Phone [Phone 1], email [Email 1].'));
});

test('the page’s text joins a table row’s cells with tabs, so a date of birth is found in its column', async () => {
  const dom = new JSDOM('<!doctype html><body><h1>Find a person</h1><table><thead><tr><th>Name</th><th>Date of birth</th><th>Last updated</th></tr></thead><tbody><tr><td>Adeyemi, Ioana</td><td>10 Mar 1992</td><td>15/09/2026</td></tr></tbody></table></body>', { url: 'http://localhost:8787/demo/biv/index.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.browser = { runtime: { onMessage: { addListener() {} }, sendMessage: async () => {} } };
  w.HTMLElement.prototype.getClientRects = function () { return [1]; };
  const listeners = [];
  w.browser.runtime.onMessage.addListener = (fn) => listeners.push(fn);
  for (const f of ['extract.js', 'locators.js', 'capture.js', 'agent.js', 'gather.js']) w.eval(readFileSync(new URL(`../../extension/lib/${f}`, import.meta.url), 'utf8'));
  const ask = (msg) => { for (const fn of listeners) { const out = fn(msg); if (out !== undefined) return out; } return undefined; };
  const { text } = await ask({ type: 'powerloader:pageText', atUrl: w.location.href });
  assert.equal(text, 'Find a person\nName\tDate of birth\tLast updated\nAdeyemi, Ioana\t10 Mar 1992\t15/09/2026');
  const { detect } = await import('../../extension/lib/privacy-detect.js');
  const dates = detect(text).filter((f) => /date/.test(f.category)).map((f) => [f.category, f.text]);
  assert.deepEqual(dates, [['date_of_birth', '10 Mar 1992'], ['date', '15/09/2026']]);
});

test('the page’s values are what it says about someone, never its own words: its main heading is one, its labels and sections aren’t', async () => {
  const dom = new JSDOM('<!doctype html><body><a href="#main">Skip to main content</a><h1>Ioana Green</h1><h2>Referral</h2><dl><dt>Referral status</dt><dd>Accepted</dd></dl><label for="s">Surname</label><input id="s" value="Green"><button>Mark as done</button><p><a href="x.html">Rent account HH-37571</a></p></body>', { url: 'http://localhost:8787/demo/x.html', runScripts: 'outside-only' });
  const w = dom.window;
  w.browser = { runtime: { onMessage: { addListener() {} }, sendMessage: async () => {} } };
  w.HTMLElement.prototype.getClientRects = function () { return [1]; };
  const listeners = [];
  w.browser.runtime.onMessage.addListener = (fn) => listeners.push(fn);
  for (const f of ['extract.js', 'locators.js', 'capture.js', 'agent.js', 'gather.js']) w.eval(readFileSync(new URL(`../../extension/lib/${f}`, import.meta.url), 'utf8'));
  const ask = (msg) => { for (const fn of listeners) { const out = fn(msg); if (out !== undefined) return out; } return undefined; };
  assert.deepEqual([...await ask({ type: 'powerloader:values' })], ['Ioana Green', 'Accepted', 'Green', 'Rent account HH-37571']);
});

// ------------------------------------------------------------------ the card on the Privacy tab

test('the card: off until turned on; on, it says what this page is to the filter', async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'moz-extension://x/sidebar/sidebar.html' });
  windows.push(dom.window);
  const saved = [];
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement });
  globalThis.browser = {
    storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, managed: { get: async () => ({}) }, onChanged: { addListener() {} } },
    runtime: { id: 'x', getURL: (p) => p, getManifest: () => ({ version: 't' }), sendMessage: async (m) => { if (m?.patch || m?.type) saved.push(m); return {}; }, onMessage: { addListener() {} } },
    tabs: { query: async () => [], sendMessage: async () => {} },
  };
  const { filterCard: card } = await import('../../extension/sidebar/filter.js');
  const { draw } = await import('./helpers/draw.js');
  const filterCard = (ctx) => draw(card(ctx));
  const context = (privacyFilter, info = { access: true, blocked: {} }, privacy = { useModel: false }) => ({
    data: { settings: { privacyFilter, privacy }, policy: null }, lib: null, act: { refresh() {}, requestAccess() {} },
    ui: { page: { url: 'https://records.example.gov.uk/client/7' }, info },
  });
  const off = filterCard(context(undefined));
  assert.equal(off.querySelector('[data-key=pf-pill]').textContent, 'Off');
  assert.equal(off.querySelector('[data-key=pf-on]').checked, false);
  assert.equal(off.querySelector('[data-key=pf-links]'), null, 'the choices appear once it is on');
  const on = filterCard(context({ on: true, show: 'fake' }));
  assert.equal(on.querySelector('[data-key=pf-show-fake]').getAttribute('aria-pressed'), 'true');
  assert.equal(on.querySelector('[data-key=pf-links]').checked, true);
  assert.match(on.querySelector('[data-key=pf-status]').textContent, /privacy model is off, so only the case’s values and the library’s patterns/);
  assert.match(filterCard(context({ on: true }, { access: false, blocked: {} })).querySelector('[data-key=pf-status]').textContent, /isn’t filtered: Power Loader hasn’t been given this site/);
  assert.match(filterCard(context({ on: true }, { access: true, blocked: { read: true } })).querySelector('[data-key=pf-status]').textContent, /site rules stop Power Loader reading it/);
  assert.match(filterCard(context({ on: true }, { access: true, blocked: {} }, {})).querySelector('[data-key=pf-status]').textContent, /stay covered until the privacy model is ready/);
  assert.match(filterCard(context({ on: true, preserveLinks: false })).textContent, /will no longer open the right page/);
});
