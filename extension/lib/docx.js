// A Word document (.docx) filled in from a case: a document step's template, with each {fieldKey} and each
// Word merge field (Mailings › Insert Merge Field) replaced by the case's value, as a person reads it. No
// library: a .docx is a zip of XML parts, read here and written again, stored, with lib/zip.js. Pure apart from
// DecompressionStream, which Firefox and Node both have.
import { zipFiles } from './zip.js';

const VAR = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
// A template kept with a flow, at most: as base64 in the flow's JSON it stays under library sync's 2 MB a file.
export const MAX_TEMPLATE = 1_000_000;
// A template the caseworker picks for one document, at most: it is only held while they make it.
export const MAX_PICKED = 20_000_000;
// The built-in name for the day the document is made, beside ref: {today}, or a merge field called Today.
export const TODAY = 'today';

// ------------------------------------------------------------------ dates

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n, w = 2) => String(n).padStart(w, '0');
/** A day on this computer's clock as YYYY-MM-DD. */
export const isoDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * A YYYY-MM-DD date written with a Word date picture (a merge field's \@ switch): d dd ddd dddd for the day,
 * M MM MMM MMMM (or m…) for the month, yy yyyy for the year, 'text' as it is, and anything else as it is. With no
 * picture, as a person reads it: 3 Mar 2026. null when the date isn't one.
 */
export function formatDate(iso, picture = 'd MMM yyyy') {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  const parts = {
    d: String(d), dd: pad(d), ddd: DAYS[day.getUTCDay()].slice(0, 3), dddd: DAYS[day.getUTCDay()],
    M: String(mo), MM: pad(mo), MMM: MONTHS[mo - 1].slice(0, 3), MMMM: MONTHS[mo - 1],
    y: pad(y % 100), yy: pad(y % 100), yyy: String(y), yyyy: String(y),
  };
  // A document's date has no time, so m is the month too, as people often write it (d mmmm yyyy).
  return String(picture).replace(/'([^']*)'|d{1,4}|[Mm]{1,4}|y{1,4}/g, (t, lit) => (lit !== undefined ? lit : parts[t.replace(/m/g, 'M')] ?? t));
}

// A merge field's date picture: \@ "d MMMM yyyy", or \@ dd/MM/yyyy with no spaces. null when it has none.
const PICTURE = /\\@\s*(?:"([^"]*)"|([^\s\\]+))/;
const pictureOf = (instr) => { const m = PICTURE.exec(unescape(instr)); return m ? (m[1] ?? m[2]) : null; };

// ------------------------------------------------------------------ zip

const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;

async function inflate(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files in a .zip, in their order: [{ name, data: Uint8Array }]. Throws, in plain words, on one it can't read. */
export async function readZip(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) if (u32(b, i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('This isn’t a Word document (.docx)');
  const count = u16(b, end + 10);
  let at = u32(b, end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('This Word document is too large to read');
  const dec = new TextDecoder();
  const out = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > b.length || u32(b, at) !== 0x02014b50) throw new Error('This Word document is damaged');
    const flags = u16(b, at + 8);
    const method = u16(b, at + 10);
    const size = u32(b, at + 20);
    const nameLen = u16(b, at + 28);
    const local = u32(b, at + 42);
    const name = dec.decode(b.subarray(at + 46, at + 46 + nameLen));
    if (flags & 1) throw new Error('This Word document is protected with a password: save a copy without one');
    if (size === 0xffffffff || local === 0xffffffff) throw new Error('This Word document is too large to read');
    if (u32(b, local) !== 0x04034b50) throw new Error('This Word document is damaged');
    const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
    const raw = b.subarray(start, start + size);
    if (method === 0) out.push({ name, data: raw.slice() });
    else if (method === 8) out.push({ name, data: await inflate(raw) });
    else throw new Error('This Word document is compressed in a way Power Loader can’t read');
    at += 46 + nameLen + u16(b, at + 30) + u16(b, at + 32);
  }
  return out;
}

// ------------------------------------------------------------------ base64, for a template kept with a flow

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(text) {
  const s = atob(String(text || ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export const isBase64 = (s) => typeof s === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(s) && s.length % 4 === 0;

// ------------------------------------------------------------------ XML text

const unescape = (s) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }[e.toLowerCase()];
  if (named) return named;
  const code = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
  try { return String.fromCodePoint(code); } catch { return m; }
});
// Characters XML can't hold (a value from a page could have them) go; a new line is a line break in Word.
const BREAK = '\u0000';
const clean = (v) => String(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/\t/g, ' ').replace(/\n/g, BREAK);
const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(new RegExp(BREAK, 'g'), '</w:t><w:br/><w:t xml:space="preserve">');

// The parts of a document that hold its words.
const isTextPart = (name) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(name);
// A run's text, <w:t>…</w:t> or <w:t/>; not <w:tab/>, <w:tbl> or <w:txbxContent>.
const T = /<w:t(?:\s[^>]*[^/])?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>/g;
const PARA = /<\/?w:p[\s>/]/;

// ------------------------------------------------------------------ merge field names

const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
/**
 * The case value a Word merge field's name stands for: the field with that key (any case), or whose label it is
 * (spaces as _ or left out, any case); ref is the case reference, and Today the day it is made (unless a field
 * is called that). null when it is none of them.
 */
export function mergeKey(name, fields = {}) {
  if (Object.hasOwn(fields, name) || name === 'ref') return name;
  const want = squash(name);
  if (!want) return null;
  if (want === 'ref' || want === 'casereference') return 'ref';
  for (const k of Object.keys(fields)) if (squash(k) === want) return k;
  for (const [k, f] of Object.entries(fields)) if (f?.label && squash(f.label) === want) return k;
  if (want === 'today' || want === 'todaysdate') return TODAY;
  return null;
}

const MERGEFIELD = /^\s*MERGEFIELD\s+(?:"([^"]+)"|([^\s\\]+))/i;
const mergeName = (instr) => { const m = MERGEFIELD.exec(unescape(instr)); return m ? (m[1] || m[2]).trim() : null; };

// Each complex field in a part: from the run with its begin to the run with its end, with the instruction
// (the text of its <w:instrText>s) and whether a field is inside it. Runs found by their place, not nesting.
function complexFields(xml) {
  const out = [];
  const CHAR = /<w:fldChar\b[^>]*w:fldCharType="(begin|separate|end)"[^>]*\/?>/g;
  const stack = [];
  let m;
  while ((m = CHAR.exec(xml))) {
    if (m[1] === 'begin') stack.push({ begin: m.index, nested: false });
    else if (m[1] === 'separate' && stack.length) stack[stack.length - 1].separate = m.index;
    else if (m[1] === 'end' && stack.length) {
      const f = stack.pop();
      if (stack.length) stack[stack.length - 1].nested = true;
      f.end = m.index + m[0].length;
      const runStart = Math.max(xml.lastIndexOf('<w:r>', f.begin), xml.lastIndexOf('<w:r ', f.begin));
      const runEnd = xml.indexOf('</w:r>', f.end);
      if (runStart < 0 || runEnd < 0) continue;
      const instrPart = xml.slice(f.begin, f.separate ?? f.end);
      const instr = [...instrPart.matchAll(/<w:instrText(?:\s[^>]*)?>([\s\S]*?)<\/w:instrText>/g)].map((x) => x[1]).join('');
      const firstRun = xml.slice(runStart, xml.indexOf('</w:r>', f.begin));
      out.push({ start: runStart, stop: runEnd + 6, instr, nested: f.nested, rPr: /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(firstRun)?.[0] || '' });
    }
  }
  // Outer fields only: a merge field inside an IF is left for Word.
  return out.filter((f) => !out.some((g) => g !== f && g.start <= f.start && g.stop >= f.stop));
}

const SIMPLE = /<w:fldSimple\b[^>]*?w:instr="([^"]*)"(?:[^>]*[^/])?>([\s\S]*?)<\/w:fldSimple>/g;

// ------------------------------------------------------------------ what a template uses

function partNames(xml) {
  const names = new Set();
  const merge = new Set();
  // {name}s, in the text of each paragraph, joined across runs.
  for (const group of textGroups(xml)) for (const m of group.text.matchAll(VAR)) names.add(m[1]);
  for (const m of xml.matchAll(SIMPLE)) { const n = mergeName(m[1]); if (n) merge.add(n); }
  for (const f of complexFields(xml)) { const n = mergeName(f.instr); if (n) merge.add(n); }
  return { names, merge };
}

/** What a template uses: { names: [{name}s], merge: [merge field names] }. Throws on a file that isn't a .docx. */
export async function templateFields(bytes) {
  const files = await readZip(bytes);
  if (!files.some((f) => f.name === 'word/document.xml')) throw new Error('This isn’t a Word document (.docx)');
  const dec = new TextDecoder();
  const names = new Set();
  const merge = new Set();
  for (const f of files.filter((x) => isTextPart(x.name))) {
    const got = partNames(dec.decode(f.data));
    got.names.forEach((n) => names.add(n));
    got.merge.forEach((n) => merge.add(n));
  }
  return { names: [...names], merge: [...merge] };
}

// ------------------------------------------------------------------ the merge

// The runs' texts of each paragraph: [{ items: [{ start, end, open, text }], text }], where a paragraph
// starts or ends between two texts. A {name} Word split over several runs is whole in a group's text.
function textGroups(xml) {
  const groups = [];
  let items = [];
  let last = 0;
  const flush = () => { if (items.length) groups.push({ items, text: items.map((i) => i.text).join('') }); items = []; };
  for (const m of xml.matchAll(T)) {
    if (PARA.test(xml.slice(last, m.index))) flush();
    items.push({ start: m.index, end: m.index + m[0].length, text: unescape(m[1] || '') });
    last = m.index + m[0].length;
  }
  flush();
  return groups;
}

function mergeText(xml, vars, missing) {
  const edits = [];
  for (const g of textGroups(xml)) {
    const texts = g.items.map((i) => i.text);
    const starts = [];
    let n = 0;
    for (const t of texts) { starts.push(n); n += t.length; }
    const matches = [...g.text.matchAll(VAR)];
    if (!matches.length) continue;
    let changed = false;
    // Right to left, so each match's places in the texts are still right.
    for (const m of matches.reverse()) {
      const v = vars[m[1]];
      if (v == null || v === '') { missing.add(m[1]); continue; }
      const s = m.index;
      const e = s + m[0].length;
      texts.forEach((t, i) => {
        const ts = starts[i];
        const te = ts + t.length;
        if (te <= s || ts >= e) return;
        const a = Math.max(s, ts) - ts;
        const b = Math.min(e, te) - ts;
        texts[i] = t.slice(0, a) + (s >= ts && s < te ? clean(v) : '') + t.slice(b);
      });
      changed = true;
    }
    if (!changed) continue;
    g.items.forEach((it, i) => { if (texts[i] !== it.text) edits.push({ start: it.start, end: it.end, text: `<w:t xml:space="preserve">${escape(texts[i])}</w:t>` }); });
  }
  return applyEdits(xml, edits);
}

function applyEdits(xml, edits) {
  let out = xml;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

const valueRun = (rPr, v) => `<w:r>${rPr}<w:t xml:space="preserve">${escape(clean(v))}</w:t></w:r>`;

// A merge field's value: the case's, or a date written with the field's \@ picture when it has one.
function fieldValue(key, instr, vars, dates) {
  const v = key ? vars[key] : null;
  if (v == null || v === '') return v;
  const picture = pictureOf(instr);
  return (picture && formatDate(dates[key], picture)) || v;
}

function mergeFields(xml, vars, fields, dates, missing) {
  // Simple fields: <w:fldSimple w:instr="MERGEFIELD name"> with its result runs inside.
  let out = xml.replace(SIMPLE, (all, instr, inner) => {
    const name = mergeName(instr);
    if (!name) return all;
    const key = mergeKey(name, fields);
    const v = fieldValue(key, instr, vars, dates);
    if (v == null || v === '') { missing.add(key || name); return all; }
    return valueRun(/<w:rPr>[\s\S]*?<\/w:rPr>/.exec(inner || '')?.[0] || '', v);
  });
  // Complex fields: begin, the instruction, separate, the result, end, each in runs of their own.
  const edits = [];
  for (const f of complexFields(out)) {
    const name = mergeName(f.instr);
    if (!name || f.nested) continue;
    const key = mergeKey(name, fields);
    const v = fieldValue(key, f.instr, vars, dates);
    if (v == null || v === '') { missing.add(key || name); continue; }
    edits.push({ start: f.start, end: f.stop, text: valueRun(f.rPr, v) });
  }
  out = applyEdits(out, edits);
  return out;
}

/**
 * Fill a template from a case's values (caseVars(), as text). vars: { ref, fieldKey: value }; fields: the
 * flow's fields, to match merge fields by label. now: when it is made, for {today} (unless a field is called
 * today) and the files' times. dates: { fieldKey: YYYY-MM-DD } for the case's dates, so a merge field's \@
 * picture can write them its way. A name with no value is left as it is and is in missing.
 * Returns { bytes: Uint8Array (.docx), missing: [name] }.
 */
export async function mergeDocx(bytes, values, fields = {}, { now = new Date(), dates: caseDates = {} } = {}) {
  const today = Object.hasOwn(fields, TODAY) ? {} : { [TODAY]: formatDate(isoDay(now)) };
  const vars = { ...values, ...today };
  const dates = { ...caseDates, ...(today[TODAY] ? { [TODAY]: isoDay(now) } : {}) };
  const files = await readZip(bytes);
  if (!files.some((f) => f.name === 'word/document.xml')) throw new Error('This isn’t a Word document (.docx)');
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const missing = new Set();
  const out = files.map(({ name, data }) => {
    if (isTextPart(name)) {
      const xml = mergeFields(mergeText(dec.decode(data), vars, missing), vars, fields, dates, missing);
      return [name, enc.encode(xml)];
    }
    // The mail merge's data source goes, or Word asks for it when the document opens.
    if (name === 'word/settings.xml') return [name, enc.encode(dec.decode(data).replace(/<w:mailMerge>[\s\S]*?<\/w:mailMerge>|<w:mailMerge\/>/g, ''))];
    return [name, data];
  });
  return { bytes: zipFiles(out, now), missing: [...missing] };
}
