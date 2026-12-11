// A Word document filled in from a case (lib/docx.js): {fieldKey}s, even ones Word split over several runs,
// and Word merge fields, replaced by the case's values in the body, headers and footers; the file read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { crc32, zipFiles } from '../../extension/lib/zip.js';
import { formatDate, fromBase64, mergeDocx, mergeKey, readZip, templateFields, toBase64 } from '../../extension/lib/docx.js';

const { window } = new JSDOM('');
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const body = (inner) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${inner}</w:body></w:document>`;
const part = (tag, inner) => `<?xml version="1.0" encoding="UTF-8"?><w:${tag} ${W}>${inner}</w:${tag}>`;
const run = (t, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const para = (...runs) => `<w:p>${runs.join('')}</w:p>`;
const BOLD = '<w:rPr><w:b/></w:rPr>';

async function deflate(text) {
  const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// A .docx as Word writes one: its parts deflated (method 8), which zipFiles doesn't do, so it is patched in.
async function deflatedZip(entries) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [path, text] of entries) {
    const name = enc.encode(path);
    const raw = enc.encode(text);
    const data = await deflate(text);
    const head = (sig, central) => {
      const b = new DataView(new ArrayBuffer(central ? 46 : 30));
      let i = 0;
      const u16 = (v) => { b.setUint16(i, v, true); i += 2; };
      const u32 = (v) => { b.setUint32(i, v >>> 0, true); i += 4; };
      u32(sig);
      if (central) u16(20);
      u16(20); u16(0x800); u16(8); u16(0); u16(0); u32(crc32(raw)); u32(data.length); u32(raw.length); u16(name.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(offset); }
      return new Uint8Array(b.buffer);
    };
    const local = head(0x04034b50, false);
    locals.push(local, name, data);
    centrals.push(head(0x02014b50, true), name);
    offset += local.length + name.length + data.length;
  }
  const size = centrals.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const FIELDS = { title: { label: 'Title' }, lastName: { label: 'Last name' }, address: { label: 'Address' }, postcode: { label: 'Postcode' }, firstName: { label: 'First name' } };
const VARS = { ref: 'HSG-1042', title: 'Ms', lastName: 'Smith & <Jones>', address: '1 High Street\nTown', postcode: 'AB1 2CD', firstName: 'Ann' };

const complex = (name, shown, rPr = '', sw = '') => `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve"> MERGEFIELD ${name} ${sw}\\* MERGEFORMAT </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>«${shown}»</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;

const TEMPLATE = [
  ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
  ['word/document.xml', body([
    // {lastName} as Word often keeps it: split over three runs, the middle one bold.
    para(run('Dear {title} {last'), run('Na', BOLD), run('me},')),
    para(run('{address}')),
    para('<w:fldSimple w:instr=" MERGEFIELD postcode "><w:r><w:rPr><w:i/></w:rPr><w:t>«postcode»</w:t></w:r></w:fldSimple>'),
    para(complex('First_Name', 'First_Name', BOLD)),
    para(run('Unknown {missingThing} and '), '<w:r><w:t/></w:r>', run('tab'), '<w:r><w:tab/></w:r>'),
  ].join(''))],
  ['word/header1.xml', part('hdr', para(run('Ref {ref}')))],
  ['word/footer1.xml', part('ftr', para(run('{po'), run('stcode}')))],
  ['word/settings.xml', part('settings', '<w:mailMerge><w:mainDocumentType w:val="formLetters"/><w:dataSource r:id="rId1"/></w:mailMerge><w:zoom w:percent="100"/>')],
];

const textOf = (xml) => [...xml.matchAll(/<w:t(?:\s[^>]*[^/])?>([\s\S]*?)<\/w:t>|<w:br\/>/g)].map((m) => (m[0] === '<w:br/>' ? '\n' : m[1])).join('')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const wellFormed = (xml) => {
  const doc = new window.DOMParser().parseFromString(xml.replace(/r:id=/g, 'w:rid='), 'application/xml');
  return !doc.getElementsByTagName('parsererror').length;
};

test('a template’s {names} and merge fields are filled in, in the body, headers and footers, and the file reads back', async () => {
  const bytes = await deflatedZip(TEMPLATE);
  const used = await templateFields(bytes);
  assert.deepEqual(used.names.sort(), ['address', 'lastName', 'missingThing', 'postcode', 'ref', 'title']);
  assert.deepEqual(used.merge.sort(), ['First_Name', 'postcode']);

  const { bytes: out, missing } = await mergeDocx(bytes, VARS, FIELDS, { now: new Date(2026, 0, 2) });
  assert.deepEqual(missing, ['missingThing'], 'a name with no value is left in and reported');
  const files = Object.fromEntries((await readZip(out)).map((f) => [f.name, new TextDecoder().decode(f.data)]));
  assert.deepEqual(Object.keys(files), TEMPLATE.map(([n]) => n), 'every part, in its order');
  for (const [n, xml] of Object.entries(files)) assert.ok(wellFormed(xml), `${n} is well-formed XML`);

  const doc = files['word/document.xml'];
  assert.match(textOf(doc), /^Dear Ms Smith & <Jones>,/, 'split over runs, and the value as it is');
  assert.ok(doc.includes('Smith &amp; &lt;Jones&gt;'), 'escaped in the XML');
  assert.ok(!/\{last|Na<|me\}/.test(doc), 'nothing of the split name is left');
  assert.ok(doc.includes('1 High Street</w:t><w:br/><w:t xml:space="preserve">Town'), 'a new line is a line break');
  assert.ok(doc.includes('<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">AB1 2CD</w:t></w:r>'), 'a simple merge field, its formatting kept');
  assert.ok(!doc.includes('fldSimple') && !doc.includes('fldChar') && !doc.includes('«'), 'the merge fields are now text');
  assert.ok(doc.includes(`<w:r>${BOLD}<w:t xml:space="preserve">Ann</w:t></w:r>`), 'a complex merge field matched by its label');
  assert.ok(doc.includes('{missingThing}'));
  assert.ok(doc.includes('<w:tab/>'), 'tabs are left alone');
  assert.equal(textOf(files['word/header1.xml']), 'Ref HSG-1042');
  assert.equal(textOf(files['word/footer1.xml']), 'AB1 2CD');
  assert.ok(!files['word/settings.xml'].includes('mailMerge'), 'no data source for Word to ask for');
  assert.ok(files['word/settings.xml'].includes('<w:zoom'));
});

test('a merge field’s name is a field’s key or label, in any case, with spaces as _ or left out', () => {
  assert.equal(mergeKey('lastName', FIELDS), 'lastName');
  assert.equal(mergeKey('LASTNAME', FIELDS), 'lastName');
  assert.equal(mergeKey('Last_Name', FIELDS), 'lastName');
  assert.equal(mergeKey('Postcode', FIELDS), 'postcode');
  assert.equal(mergeKey('Case_Reference', FIELDS), 'ref');
  assert.equal(mergeKey('Shoe_size', FIELDS), null);
});

test('a value missing for a merge field leaves the field as it is', async () => {
  const bytes = zipFiles([['word/document.xml', body(para(complex('postcode', 'postcode')))]]);
  const { bytes: out, missing } = await mergeDocx(bytes, { ref: 'X' }, FIELDS);
  assert.deepEqual(missing, ['postcode']);
  const doc = new TextDecoder().decode((await readZip(out))[0].data);
  assert.ok(doc.includes('MERGEFIELD postcode'));
});

test('a file that isn’t a .docx, or is protected with a password, is refused in plain words', async () => {
  await assert.rejects(templateFields(new TextEncoder().encode('not a zip at all')), /isn’t a Word document/);
  await assert.rejects(templateFields(zipFiles([['a.txt', 'x']])), /isn’t a Word document/);
  const locked = zipFiles([['word/document.xml', body('')]]);
  // Set the encrypted flag on the central directory entry.
  const view = new DataView(locked.buffer);
  const cd = view.getUint32(locked.length - 6, true);
  view.setUint16(cd + 8, view.getUint16(cd + 8, true) | 1, true);
  await assert.rejects(templateFields(locked), /password/);
});

test('a template kept as base64 comes back byte for byte', () => {
  const bytes = new Uint8Array(70000).map((_, i) => (i * 31) & 0xff);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
});

test('{today} and a Today merge field are the day it is made; a merge field’s \\@ picture writes a date its way', async () => {
  const fields = { ...FIELDS, decided: { label: 'Decision date', type: 'date' } };
  const bytes = zipFiles([['word/document.xml', body([
    para(run('Dated {today}')),
    para('<w:fldSimple w:instr=" MERGEFIELD Today \\@ &quot;dddd d MMMM yyyy&quot; "><w:r><w:t>«Today»</w:t></w:r></w:fldSimple>'),
    para(complex('Decision_Date', 'Decision_Date', '', '\\@ "dd/MM/yyyy" ')),
    para(complex('decided', 'decided')),
    para(complex('lastName', 'lastName', '', '\\@ "d MMMM yyyy" ')),
  ].join(''))]]);
  assert.deepEqual((await templateFields(bytes)).merge.map((n) => mergeKey(n, fields)), ['today', 'decided', 'decided', 'lastName']);
  const { bytes: out, missing } = await mergeDocx(bytes, { ...VARS, decided: '3 Mar 2026' }, fields, { now: new Date(2026, 11, 11, 9), dates: { decided: '2026-03-03' } });
  assert.deepEqual(missing, []);
  const text = textOf(new TextDecoder().decode((await readZip(out))[0].data));
  assert.equal(text, 'Dated 11 Dec 2026Friday 11 December 202603/03/20263 Mar 2026Smith & <Jones>', 'no picture: as a person reads it; a picture on a value that isn’t a date is ignored');
  // A field the flow calls today is the case's, not the day.
  const own = await mergeDocx(zipFiles([['word/document.xml', body(para(run('{today}')))]]), { today: 'x' }, { today: { label: 'Today' } });
  assert.equal(textOf(new TextDecoder().decode((await readZip(own.bytes))[0].data)), 'x');
});

test('a Word date picture: day, month and year in their forms, quoted text kept, a date that isn’t one refused', () => {
  assert.equal(formatDate('2026-03-03'), '3 Mar 2026');
  assert.equal(formatDate('2026-03-03', 'd MMMM yyyy'), '3 March 2026');
  assert.equal(formatDate('2026-03-03', 'dd/MM/yy'), '03/03/26');
  assert.equal(formatDate('2026-03-03', 'dddd, d mmmm yyyy'), 'Tuesday, 3 March 2026', 'm is the month too');
  assert.equal(formatDate('2026-03-03', "'Day' d"), 'Day 3');
  assert.equal(formatDate('2026-02-30', 'd'), null);
});
