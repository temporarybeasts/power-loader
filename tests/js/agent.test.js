// The in-page agent on the demo pages: pick-mode selectors, label lists and probes.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { agentOn } from './helpers/agent.js';
import { eventually } from '../tools/test-time.mjs';

test('pick mode offers readable values with selectors that use labels and structure, not values', async () => {
  const a = agentOn('client-1042.html');
  const { candidates } = await a.ask({ type: 'powerloader:pickStart', selected: [] });
  const by = Object.fromEntries(candidates.map((c) => [c.value, c.selector]));
  assert.equal(by.Maria, 'label(First name)');
  assert.equal(by['QQ 12 34 56 C'], 'label(NI number)');
  assert.equal(by['07700 900123'], '#c-phone');
  assert.match(by['Maria Kowalska'], /h1/);
  for (const c of candidates) assert.ok(!c.selector.includes(c.value) || c.value.length < 4, `selector ${c.selector} contains its value`);
  const probe = await a.ask({ type: 'powerloader:probe', profile: { fields: { firstName: by.Maria, nino: by['QQ 12 34 56 C'] } } });
  assert.deepEqual(probe.firstName, { count: 1, value: 'Maria' });
  assert.equal(a.doc.querySelectorAll('[data-powerloader-pick]').length, candidates.length);
  // Synthetic clicks from page scripts are not trusted, so they can't pick anything.
  a.doc.querySelector('[data-powerloader-pick]').dispatchEvent(new a.w.MouseEvent('click', { bubbles: true }));
  assert.equal(a.sent.length, 0);
  await a.ask({ type: 'powerloader:pickStop' });
  assert.equal(a.doc.querySelectorAll('[data-powerloader-pick]').length, 0);
  assert.equal(a.doc.getElementById('powerloader-pick-style'), null);
});

test('labels on the page can be added without a pointer', async () => {
  const a = agentOn('rent-account-1042.html');
  const labels = await a.ask({ type: 'powerloader:labels' });
  const by = Object.fromEntries(labels.map((l) => [l.label, l]));
  assert.deepEqual(by['Monthly rent'], { label: 'Monthly rent', selector: '#tenancy label(Monthly rent)', value: '£725.00' });
  const { candidates } = await a.ask({ type: 'powerloader:pickStart', selected: ['#tenancy label(Arrears)'] });
  assert.ok(candidates.some((c) => c.selector === '#tenancy label(Arrears)' && c.value === '£1,245.60'));
  assert.equal(a.doc.querySelector('[data-powerloader-pick="on"]').textContent, '£1,245.60');
});

// Site rules (docs/plans/site-access-lists.md at v1.1.0): ask() checks the tab's address and sends it as atUrl. The agent
// refuses when the page has moved on since, so a pushState or redirect between the check and the act fails safe.
test('every message that reads, fills, draws or captures refuses when the address changed after the check', async () => {
  const a = agentOn('client-1042.html');
  const checked = a.w.location.href;
  const profile = { fields: { firstName: 'label(First name)' } };
  const msgs = [
    { type: 'powerloader:applies', profiles: [profile] }, { type: 'powerloader:extract', profile }, { type: 'powerloader:capture' },
    { type: 'powerloader:describeForm' }, { type: 'powerloader:probe', profile }, { type: 'powerloader:values' }, { type: 'powerloader:labels' },
    { type: 'powerloader:pageText' }, { type: 'powerloader:highlightPII', text: '', spans: [] }, { type: 'powerloader:pickStart', selected: [] },
    { type: 'powerloader:pickSelected', selected: [] }, { type: 'powerloader:overrideStart' }, { type: 'powerloader:annotate', notes: [] },
    { type: 'powerloader:pickTarget' }, { type: 'powerloader:selectRegion' }, { type: 'powerloader:fill', plan: { items: [] } },
    { type: 'powerloader:previewShow', id: 'x', text: '', spans: [] }, { type: 'powerloader:previewUpdate', id: 'x', spans: [] },
  ];
  // Checked here, and still here (a fragment doesn't count): answered.
  const ok = await a.ask({ type: 'powerloader:extract', profile, atUrl: `${checked}#top` });
  assert.equal(ok.data.firstName, 'Maria');
  // The page moves on with pushState (a single-page app), as a page script could between check and read.
  a.w.history.pushState({}, '', '/demo/finance/ledger.html');
  for (const m of msgs) await assert.rejects(a.ask({ ...m, atUrl: checked }), /The page changed: try again/, m.type);
  // Messages that need no check still work.
  assert.deepEqual(await a.ask({ type: 'powerloader:scroll' }), { x: 0, y: 0 });
});

test('notes drawn for an address are taken away when a single-page app moves to another one', async () => {
  const a = agentOn('rent-account-1042.html');
  const notes = [{ id: 'n1', selector: '#payments', type: 'expanded', style: '', nodes: ['Check the payments'] }];
  const out = await a.ask({ type: 'powerloader:annotate', notes, atUrl: a.w.location.href });
  assert.deepEqual(out.shown, ['n1']);
  assert.equal(a.doc.querySelectorAll('powerloader-note').length, 1);
  a.w.history.pushState({}, '', '/demo/finance/ledger.html');
  // The agent looks for a new address every 400 ms.
  await eventually(() => assert.equal(a.doc.querySelectorAll('powerloader-note').length, 0));
});

// What the assistant would read, shown on the page (sidebar/look.js): drawn over the page in a closed shadow root,
// and a CSS highlight for the tint, so the page's own DOM never changes; taken away, the page is as it was.
function previewOn(page, { highlights = false } = {}) {
  const a = agentOn(page);
  const { w } = a;
  const rect = { left: 10, top: 20, right: 60, bottom: 36, width: 50, height: 16, x: 10, y: 20 };
  w.Range.prototype.getClientRects = function () { return [rect]; };
  w.Range.prototype.getBoundingClientRect = function () { return rect; };
  w.HTMLElement.prototype.getBoundingClientRect = function () { return rect; };
  w.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  w.cancelAnimationFrame = (id) => clearTimeout(id);
  // Reduced motion: drawn at once, put back at once.
  w.matchMedia = (q) => ({ matches: /reduce/.test(q) });
  const roots = [];
  const attach = w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow = function (o) { const r = attach.call(this, o); roots.push(r); return r; };
  let registry = null;
  if (highlights) {
    w.Highlight = class extends Set {};
    registry = new Map();
    w.CSS = { ...(w.CSS || {}), escape: w.CSS?.escape || ((x) => x), highlights: registry };
  }
  return { ...a, roots, registry, layer: () => roots.at(-1) };
}

test('what the assistant would read is drawn over the page, values covered by their placeholders, and the page put back as it was', async () => {
  const a = previewOn('client-1042.html', { highlights: true });
  const before = a.doc.body.innerHTML;
  const { text } = await a.ask({ type: 'powerloader:pageText' });
  const at = (v) => text.indexOf(v);
  const spans = [
    { key: 'k-name', start: at('Maria Kowalska'), end: at('Maria Kowalska') + 14, redact: true, label: 'Name 1', toggle: true },
    { key: 'k-nino', start: at('QQ 12 34 56 C'), end: at('QQ 12 34 56 C') + 13, redact: false, label: 'NI number', toggle: true },
    { key: 'k-mail', start: at('maria.k@example.org'), end: at('maria.k@example.org') + 19, redact: true, label: 'Email 1', toggle: false },
  ];
  assert.ok(spans.every((x) => x.start >= 0), 'the values are in the page’s text');
  // Only the text as read: a page that changed since isn't drawn on.
  await assert.rejects(a.ask({ type: 'powerloader:previewShow', id: 'p1', text: `${text}!`, spans }), /The page changed since it was read/);
  const out = await a.ask({ type: 'powerloader:previewShow', id: 'p1', text, spans });
  assert.deepEqual(out, { shown: 3, tint: 'highlight' });
  await eventually(() => assert.ok([...a.layer().querySelectorAll('.cover')].every((c) => c.classList.contains('on'))));
  assert.equal(a.doc.body.innerHTML, before, 'the page’s own DOM is unchanged');
  assert.ok(a.registry.get('powerloader-read').size > 10, 'its text tinted by a highlight');
  assert.match(a.doc.getElementById('powerloader-preview-style').textContent, /::highlight\(powerloader-read\)/);
  const layer = a.layer();
  const covers = [...layer.querySelectorAll('.cover')];
  assert.deepEqual(covers.map((c) => c.querySelector('b')?.textContent), ['Name 1', '[Email 1]'], 'text covered by its placeholder; a field by its value as sent');
  assert.ok(covers.every((c) => c.classList.contains('on')));
  assert.equal(layer.querySelectorAll('.plain').length, 1, 'sent as written: outlined');
  assert.equal(layer.querySelectorAll('.field').length, a.doc.querySelectorAll('input[value]:not([type=checkbox]), textarea').length, 'each filled field read is outlined');
  assert.match(layer.querySelector('.banner').textContent, /Highlighted: what the assistant will read/);
  // Only what can be switched answers a click; a page script's click is never trusted.
  assert.ok(covers[0].hasAttribute('data-toggle'));
  assert.ok(!covers[1].hasAttribute('data-toggle'), 'not switchable: not clickable');
  covers[0].dispatchEvent(new a.w.MouseEvent('click', { bubbles: true }));
  // Nor does a page script's click on the page's own text (the person's redacts it): stopped, as the page is paused.
  const h1Click = new a.w.MouseEvent('click', { bubbles: true, cancelable: true });
  a.doc.querySelector('h1').dispatchEvent(h1Click);
  assert.equal(h1Click.defaultPrevented, true);
  assert.equal(a.sent.length, 0);
  // Switched in the sidebar: drawn again.
  assert.equal(await a.ask({ type: 'powerloader:previewUpdate', id: 'other', spans }), false, 'another look’s update is ignored');
  assert.equal(await a.ask({ type: 'powerloader:previewUpdate', id: 'p1', spans: spans.map((x) => ({ ...x, redact: x.key === 'k-nino' ? true : x.redact, label: x.key === 'k-nino' ? 'NI number 1' : x.label })) }), true);
  await eventually(() => assert.deepEqual([...layer.querySelectorAll('.cover b')].map((b) => b.textContent), ['Name 1', 'NI number 1', '[Email 1]']));
  assert.equal(layer.querySelectorAll('.plain').length, 0);
  assert.equal(await a.ask({ type: 'powerloader:previewFocus', id: 'p1', key: 'k-nino' }), true);
  // Let in: the page as it was, the tint and its style gone.
  assert.equal(await a.ask({ type: 'powerloader:previewEnd', id: 'p1', outcome: 'sent' }), true);
  assert.equal(a.doc.querySelector('powerloader-preview'), null);
  assert.equal(a.registry.has('powerloader-read'), false);
  assert.equal(a.doc.getElementById('powerloader-preview-style'), null);
  assert.equal(a.doc.body.innerHTML, before);
});

test('a look on a page that changes: said to the sidebar; a page that moves to another address is put back at once', async () => {
  const a = previewOn('client-1042.html');
  const { text } = await a.ask({ type: 'powerloader:pageText' });
  const out = await a.ask({ type: 'powerloader:previewShow', id: 'p2', text, spans: [] });
  assert.equal(out.tint, 'boxes', 'no highlights here: the tint drawn as boxes');
  assert.ok(a.layer().querySelectorAll('.read').length > 10);
  a.doc.querySelector('h1').textContent = 'Someone else';
  const sent = () => JSON.parse(JSON.stringify(a.sent));
  await eventually(() => assert.deepEqual(sent(), [{ type: 'powerloader:previewChanged', id: 'p2' }]));
  assert.match(a.layer().querySelector('.banner').textContent, /This page changed after it was read/);
  a.w.history.pushState({}, '', '/demo/finance/ledger.html');
  await eventually(() => assert.deepEqual(sent().at(-1), { type: 'powerloader:previewChanged', id: 'p2', gone: true }));
  assert.equal(a.doc.querySelector('powerloader-preview'), null);
});

test('values beside a label are what is treated as personal while authoring; a title or body text is left to the detectors', async () => {
  const a = agentOn('client-1042.html');
  const all = await a.ask({ type: 'powerloader:values' });
  const labelled = await a.ask({ type: 'powerloader:labelledValues' });
  for (const v of ['Maria', 'QQ 12 34 56 C', '07700 900123', 'maria.k@example.org']) assert.ok(labelled.includes(v), v);
  assert.ok(all.includes('Maria Kowalska') && !labelled.includes('Maria Kowalska'), 'the page’s title: left to the detectors');
  assert.ok(labelled.length < all.length);
});

test('while a look is on the page, the page is paused: its buttons, links, forms and keys do nothing, and come back after', async () => {
  const a = previewOn('client-1042.html');
  const said = [];
  const button = a.doc.createElement('button');
  button.textContent = 'Delete case';
  button.addEventListener('click', () => said.push('button'));
  const form = a.doc.createElement('form');
  form.addEventListener('submit', (e) => { e.preventDefault(); said.push('submit'); });
  a.doc.body.append(button, form);
  a.doc.addEventListener('keydown', () => said.push('key'));
  const { text } = await a.ask({ type: 'powerloader:pageText' });
  await a.ask({ type: 'powerloader:previewShow', id: 'p3', text, spans: [] });
  const fire = () => {
    button.dispatchEvent(new a.w.MouseEvent('click', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new a.w.Event('submit', { bubbles: true, cancelable: true }));
    a.doc.body.dispatchEvent(new a.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  };
  fire();
  assert.deepEqual(said, [], 'nothing on the page heard or did anything');
  await a.ask({ type: 'powerloader:previewEnd', id: 'p3', outcome: 'cancelled' });
  fire();
  assert.deepEqual(said, ['button', 'submit', 'key'], 'put back as it was');
});
