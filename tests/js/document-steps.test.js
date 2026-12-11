// A document step: a Word template kept in the flow, filled in from the case on the Case tab and saved where
// the caseworker chooses. Compiled to steps.json, exported and imported, and checked like an email.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { JSDOM } from 'jsdom';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { demoLibrary, demoSet } from './helpers/library.js';
import { addClip, newCase, setManual } from '../../extension/lib/case.js';
import { indexLibrary } from '../../extension/lib/library.js';
import { addField, addPage, compileFlow, exportFlow, importFlow, newFlow, pagesOf, setDocument, validateFlow } from '../../extension/lib/flows.js';
import { documentErrors, documentFor, nextStepAction, stepStatus, validateSteps } from '../../extension/lib/journey.js';
import { readZip, templateFields, toBase64 } from '../../extension/lib/docx.js';
import { zipFiles } from '../../extension/lib/zip.js';
import { drawBox } from './helpers/draw.js';

const { window } = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://extension.invalid/sidebar/sidebar.html' });
Object.assign(globalThis, { window, document: window.document, Node: window.Node });
const codes = (issues) => issues.map((i) => i.code);

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docx = (text) => zipFiles([['word/document.xml', `<w:document ${W}><w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p><w:p><w:fldSimple w:instr=" MERGEFIELD Postcode "><w:r><w:t>«Postcode»</w:t></w:r></w:fldSimple></w:p></w:body></w:document>`]]);
async function template(text, name = 'Letter.docx') {
  const bytes = docx(text);
  const { names, merge } = await templateFields(bytes);
  return { name, data: toBase64(bytes), uses: names, merge };
}

test('in a flow, a document step keeps its template, checks its names, compiles to steps.json, exports and imports', async () => {
  const flow = newFlow({ name: 'Letters' });
  const last = addField(flow, { label: 'Last name' });
  addField(flow, { label: 'Postcode', type: 'postcode' });
  const page = addPage(flow, 'document');
  assert.equal(page.name, 'Document to make 1');
  assert.ok(validateFlow(flow).some((i) => i.code === 'document-bad' && /needs a Word template/.test(i.text)), 'a step with no template is a problem');
  setDocument(page, { template: await template('Dear {lastName}, about {shoeSize}'), filename: '{ref} {lastName} letter' });
  assert.ok(validateFlow(flow).some((i) => i.code === 'document-bad' && /\{shoeSize\}/.test(i.text)), 'a name that isn’t a field is a problem');
  setDocument(page, { template: await template('Dear {lastName},') });
  assert.deepEqual(validateFlow(flow).filter((i) => i.pageId === page.id), []);
  assert.ok(!validateFlow(flow).some((i) => i.key === last && i.code === 'unused'), 'a field the document uses isn’t unused');
  assert.ok(!validateFlow(flow).some((i) => i.key === 'postcode' && i.code === 'unused'), 'nor one a merge field uses, by its label');

  const { files } = compileFlow(flow);
  const s = files['steps.json'].steps.find((x) => x.id === page.id);
  assert.equal(s.role, 'document');
  assert.equal(s.document.filename, '{ref} {lastName} letter');
  assert.deepEqual(s.document.template.uses, ['lastName']);
  assert.deepEqual(s.document.template.merge, ['Postcode']);
  assert.deepEqual(validateSteps(files['steps.json'], files['fields.json'].fields), []);

  const back = pagesOf(importFlow(JSON.parse(JSON.stringify(exportFlow(flow)))), 'document')[0];
  assert.deepEqual(back.document, page.document, 'the template travels with the flow');

  assert.throws(() => setDocument(page, { template: { name: 'big.docx', data: 'A'.repeat(1_400_000) } }), /at most 1 MB/);
  assert.throws(() => setDocument(page, { template: { name: 'x.docx', data: 'not base64!' } }));
});

test('a document’s file name is its template filled in and made safe to save', () => {
  const vars = { ref: 'HSG/1042', lastName: 'O’Neil: "Jr"' };
  assert.deepEqual(documentFor({ filename: '{ref} {lastName} letter' }, vars), { filename: 'HSG 1042 O’Neil Jr letter.docx', missing: [] });
  assert.equal(documentFor({ template: { name: 'Award letter.docx' } }, vars).filename, 'Award letter HSG 1042.docx', 'no file name: the template’s, and the reference');
  assert.deepEqual(documentFor({ filename: '{nope}.docx' }, vars).missing, ['nope']);
  assert.equal(documentFor({ filename: '{ref} letter {today}' }, vars, undefined, new Date(2026, 2, 3)).filename, 'HSG 1042 letter 2026-03-03.docx', '{today} as a date that sorts');
  assert.deepEqual(documentErrors({ template: { name: 't.docx', data: 'AAAA', uses: ['today'], merge: ['Today'] }, filename: '{today}' }, {}), [], 'today is built in');
  assert.equal(documentFor({ filename: `${'a'.repeat(200)}` }, vars).filename.length, 120);
});

test('a flow’s document step is untrusted: a bad one is reported', () => {
  const set = { ...demoSet(), flow: { id: 'f-x', name: 'Imported' } };
  set.files['steps.json'] = { schema: 'powerloader-steps/1', steps: [
    { id: 'd', name: 'Letter', role: 'document', text: '', document: { template: { name: 'x.docx', data: '%%%' }, filename: '{nope}' } },
  ] };
  const lib = indexLibrary(set, { approvedHosts: ['localhost:8787'] });
  const errs = lib.problems.find((p) => p.path === 'steps.json')?.errors || [];
  assert.ok(errs.some((e) => /the document template must be a \.docx/.test(e)), errs.join('\n'));
  assert.ok(errs.some((e) => /\{nope\}/.test(e)), errs.join('\n'));
  assert.deepEqual(documentErrors(null, {}), ['needs a Word template']);
});

test('on the Case tab a document step makes the document from the case and saves it, once it has every value', async () => {
  const saved = [];
  globalThis.browser = {
    runtime: { getURL: (p) => p },
    downloads: { download: async (o) => { saved.push({ ...o, blob: resolveObjectURL(o.url) }); return 1; }, onChanged: { addListener() {}, removeListener() {} } },
  };
  const { renderCaseTab } = await import('../../extension/sidebar/caseview.js');
  const lib = demoLibrary();
  const step = { id: 'doc', name: 'Write to the client', role: 'document', text: '', links: [], document: { template: await template('Dear {title} {lastName}, of {address}'), filename: '{ref} {lastName} letter' } };
  lib.steps = [step];
  const c = newCase(lib, ['dhp']);
  c.ref = 'CM-1';
  setManual(c, 'lastName', 'Kowalska');
  setManual(c, 'title', 'Ms');
  const context = { data: { case: c, settings: {}, lib }, lib, ui: { view: {}, page: { url: 'about:blank' }, info: null }, act: { render: () => {}, refresh: () => {}, openUrl: () => {}, update: async (fn) => { fn(c, lib); } } };
  assert.equal(nextStepAction(c, lib).kind, 'document');
  const render = () => drawBox(renderCaseTab(context), document.body);
  let body = render();
  assert.match(body.textContent, /Document to make/);
  assert.match(body.textContent, /Saves as CM-1 Kowalska letter\.docx/);
  assert.equal(body.querySelector('[data-key=step-document-make]').disabled, true, 'it needs the address');
  assert.match(body.textContent, /The document needs the Address and Postcode/);
  addClip(c, lib, { source: 'x', kind: 'page', profile: { id: 'p', version: 'v1' }, name: 'x', url: '', title: 'x', capturedAt: new Date().toISOString(), values: { address: '1 High St\nTown', postcode: 'AB1 2CD' }, quotes: {}, records: [], extra: {} });
  body = render();
  const make = body.querySelector('[data-key=step-document-make]');
  assert.equal(make.disabled, false);
  make.click();
  for (let i = 0; i < 50 && !c.log.some((e) => e.activity === 'make_document'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].filename, 'CM-1 Kowalska letter.docx');
  assert.equal(saved[0].saveAs, true, 'the caseworker chooses where it goes');
  const xml = new TextDecoder().decode((await readZip(new Uint8Array(await saved[0].blob.arrayBuffer())))[0].data);
  assert.match(xml, /Dear Ms Kowalska, of 1 High St<\/w:t><w:br\/><w:t xml:space="preserve">Town/);
  assert.match(xml, /AB1 2CD/);
  assert.equal(stepStatus(c, step), 'done', 'making it completes the step');
  assert.ok(c.log.some((e) => e.activity === 'make_document' && e.detail === 'Write to the client'));
  assert.ok(!JSON.stringify(c.log).includes('Kowalska'), 'the log has no values');
});
