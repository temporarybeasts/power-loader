// The Procedures tab, in Build, and the procedure panel in a flow's overview (docs/plans/procedures.md, *Making a
// flow from a procedure*). A procedure is a written procedure Power Loader can read: it comes from the forms
// library or a file, is read-only here, and only ever becomes a draft flow, by rule (lib/procedures.js), with no
// AI. Everything in a procedure is untrusted text: it reaches the page only as text nodes, never as HTML.
import { openSection } from './settings.js';
import { h, plural, announce, describeError } from '../ui/dom.js';
import { saveFile } from '../ui/download.js';
import { confirmDialog } from '../ui/dialog.js';
import { allowed } from '../lib/access.js';
import {
  DESCRIBED, KINDS, LIMITS, PROCEDURES, procedureChanges, procedureMatches, byGroup, bySource, coverage, groupOf, dismissNote, draftFromProcedure, flattenSteps, kindOf, makeOptions,
  makeStep, setNotNeeded, setSystemAddress, systemAddress, systemAddressFromTab, tabName, useSystemAddress, validateProcedure,
} from '../lib/procedures.js';
import { ROLES, keysOf, pageOf, readsOf } from '../lib/flows.js';
import { importProcedures, removeProcedure, setProcedureSystem, updateFlow, updateFlows } from '../lib/core.js';
import { libraryFlows, openFlowAt } from './flows.js';
import { assistantButton, assistantNotes, assistantWhyNot, startAssistant } from './assistant.js';
import { Button, Paragraph } from '../ui/components.js';
import { asText, procedureVisual, viewSwitch } from './visualise.js';

export const procUi = {
  open: null, // the procedure open on the tab: { from: 'library' | 'file', id }
  search: '',
  groups: new Set(), // the groups open in the tab's lists, each `<list>-<group id>` (groupedRows())
  imported: null, // what the last import said, a line a file: [{ ok, text, warnings? }]
  editSystem: null, // a known system whose address is being changed
  making: null, // the step whose Make it… is open in the panel
  makeAs: null, // …and what it is being made into
  missingOnly: false, // the panel lists only the steps not in the flow yet
  changes: null, // the copy whose What changed is open: 'library' | 'file'
  flowId: null, // the flow the panel's state above is for: another flow starts afresh
};
// The panel's state, for the flow it is drawn for.
const PANEL_STATE = { editSystem: null, making: null, makeAs: null, missingOnly: false, changes: null };

const BLOCKED_SITE = 'Power Loader doesn’t work on this site: the site rules block it';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isWeb = (url) => /^https?:/.test(url || '');
// Text from a procedure, cut for a line in a list (the whole text is in the procedure's own view).
const cut = (s, n = 160) => { const t = String(s ?? '').trim().replace(/\s+/g, ' '); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const kindLabel = (step) => (Object.hasOwn(KINDS, step.kind) ? KINDS[step.kind].label : `${KINDS.other.label} (${cut(step.kind, 40)})`);
// After a change on the Procedures tab: drawn again (storage's change draws it once more with the new data). Not
// act.refresh(), which in Build opens the flow editor when the tab shows a page of the open flow.
const redraw = (context, flow) => (flow ? context.act.refresh() : context.act.render());
// Focus on the element with this data-key; whether there was one.
const focusKey = (key) => { const el = document.querySelector(`[data-key="${key}"]`); el?.focus(); return !!el; };
const versionOf = (doc) => (doc.version ? `version ${doc.version}` : 'no version');

// An imported procedure's warnings, worked out once for each copy read from storage (the library's are on its entry).
const warned = new WeakMap();
const warningsOf = (doc) => { if (!warned.has(doc)) warned.set(doc, validateProcedure(doc).warnings); return warned.get(doc); };

/** Every procedure on this computer: the library's, then the imported ones, each with its group named by the library. [{ from, id, doc, warnings, group, source?, file?, importedAt? }] */
export function proceduresHere({ data }) {
  return [
    ...(data.lib?.procedures || []).map((e) => ({ from: 'library', id: e.id, doc: e.doc, warnings: e.warnings || [], path: e.path, source: e.source || null, group: groupOf(e.doc, data.lib.groups) })),
    ...(data.procedures || []).filter((e) => isObj(e?.doc)).map((e) => ({ from: 'file', id: e.id, doc: e.doc, warnings: warningsOf(e.doc), file: e.file, importedAt: e.importedAt, group: groupOf(e.doc, data.lib?.groups) })),
  ];
}

/** The tab's name, which people know it by (tabName() in lib/procedures.js): the library's source, or Procedures. */
export function proceduresTabName(data, all = proceduresHere({ data })) {
  return tabName(all.filter((b) => b.from === 'library'), all.filter((b) => b.from === 'file').length);
}

// The flows made from each procedure, on this computer and the library's, worked out once a drawing: procedure id →
// [{ name, flowId } | { name, library }].
function flowsByProcedure(context) {
  const out = new Map();
  const add = (id, entry) => { if (typeof id === 'string') out.set(id, [...(out.get(id) || []), entry]); };
  for (const f of context.data.flows || []) add(f.procedure?.id, { name: f.name || 'Untitled flow', flowId: f.id });
  for (const x of libraryFlows(context)) add(x.flow.procedure?.id, { name: x.flow.name || 'Untitled flow', library: x.path });
  return out;
}

function alreadyLine(context, id, made) {
  if (!made?.length) return null;
  return h('span', { class: 'meta', 'data-key': `proc-already-${id}` }, 'Already a flow: ', made.map((m, i) => [i ? ', ' : '',
    Button({ variant: 'link', size: 's', 'data-key': `proc-flow-${id}-${i}`, onclick: () => openFlowAt(context, m.library ? { flowId: null, library: m.library } : { flowId: m.flowId }) },
      m.name, m.library ? h('span', { class: 'muted' }, ' (library)') : null)]));
}

// ------------------------------------------------------------------ systems: where each is on this computer

// What storage now has, in the data drawn from, so the drawing after a change has it (and the control focus goes
// to) before storage's own change draws it again.
const known = (context, id, address) => { context.data.procedureSystems = setSystemAddress(context.data.procedureSystems || {}, id, address); };

/** Keep a system's address on this computer and give it to the open flow's pages for that system that have none. */
async function saveSystem(context, system, raw, flow) {
  const { data } = context;
  const typed = String(raw || '').trim();
  if (!typed) { announce(`Type ${system.name}’s address, or open it in this tab and use it`, { error: true }); return; }
  let address;
  // Only scheme:// is a scheme: portal.example:8443/x and localhost:8787/x are a host and port, so get https://.
  try { address = setSystemAddress({}, system.id, /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)[system.id]; } catch (e) { announce(describeError(e), { error: true }); return; }
  // As openUrl(): the site rules are asked whatever they are (none set is none blocking).
  if (!allowed(data.access, address, 'navigate').ok) { announce(`${BLOCKED_SITE}, so ${system.name} can’t be there`, { error: true }); return; }
  try {
    await setProcedureSystem(system.id, address);
    known(context, system.id, address);
    const set = flow ? await updateFlow(flow.id, (f) => useSystemAddress(f, system.id, address)) : [];
    procUi.editSystem = null;
    announce(`${system.name} is at ${address}${set.length ? `. ${plural(set.length, 'page')} of the flow use${set.length === 1 ? 's' : ''} it` : ''}`);
  } catch (e) { announce(describeError(e), { error: true }); return; }
  await redraw(context, flow);
  focusKey(`proc-sys-${system.id}-change`);
}

async function forgetSystem(context, system, flow) {
  try {
    await setProcedureSystem(system.id, '');
    known(context, system.id, '');
    announce(`Forgot where ${system.name} is. Pages that have its address keep it.`);
  } catch (e) { announce(describeError(e), { error: true }); }
  await redraw(context, flow);
  focusKey(`proc-sys-${system.id}-url`);
}

function systemRow(context, system, flow) {
  const { ui, data } = context;
  const known = systemAddress(data.procedureSystems, system.id);
  const key = `proc-sys-${system.id}`;
  const onWeb = isWeb(ui.page?.url);
  const editing = !known || procUi.editSystem === system.id;
  const input = () => document.querySelector(`[data-key="${key}-url"]`);
  return h('li', { class: 'stack', style: 'gap:4px', 'data-key': key },
    h('b', {}, system.name),
    typeof system.hint === 'string' && system.hint ? h('span', { class: 'muted' }, system.hint) : null,
    known ? h('span', { 'data-key': `${key}-known` }, h('span', { class: 'pill ok' }, 'Known'), ' ', h('code', { style: 'overflow-wrap:anywhere' }, known)) : null,
    editing ? [
      h('div', { class: 'row' },
        Button({ size: 's', 'data-key': `${key}-here`, disabled: !onWeb, onclick: () => saveSystem(context, system, systemAddressFromTab(ui.page.url), flow) }, 'Use the current page'),
        onWeb ? null : h('span', { class: 'muted' }, 'This tab isn’t showing a web page.')),
      h('label', { for: `${key}-url` }, `Or type ${system.name}’s address`),
      h('div', { class: 'row', style: 'flex-wrap:nowrap' },
        h('input', { type: 'url', id: `${key}-url`, 'data-key': `${key}-url`, placeholder: 'https://…', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); saveSystem(context, system, input()?.value, flow); } } }),
        Button({ size: 's', 'data-key': `${key}-save`, onclick: () => saveSystem(context, system, input()?.value, flow) }, 'Save')),
      known ? Button({ variant: 'link', size: 's', 'data-key': `${key}-cancel`, style: 'align-self:flex-start', onclick: () => { procUi.editSystem = null; context.act.render(); focusKey(`${key}-change`); } }, 'Keep the address it has') : null,
    ] : h('div', { class: 'row' },
      Button({ variant: 'link', size: 's', 'data-key': `${key}-change`, onclick: () => { procUi.editSystem = system.id; context.act.render(); document.querySelector(`[data-key="${key}-url"]`)?.focus(); } }, 'Change'),
      Button({ variant: 'link-warning', size: 's', 'data-key': `${key}-forget`, onclick: () => forgetSystem(context, system, flow) }, 'Forget it')));
}

function systemsEditor(context, doc, flow) {
  const systems = Array.isArray(doc.systems) ? doc.systems : [];
  if (!systems.length) return null;
  return h('div', { class: 'stack', style: 'gap:6px', 'data-key': 'proc-systems' },
    h('h4', {}, 'Systems'),
    Paragraph({ muted: true }, 'Where each system the procedure names is on this computer. The assistant asks as it needs one; a page drafted for a system gets its address when it has none.'),
    h('ul', { class: 'plain stack', style: 'gap:10px' }, systems.map((s) => systemRow(context, s, flow))));
}

// ------------------------------------------------------------------ the Procedures tab

async function importFiles(context, list) {
  const files = [...list];
  if (!files.length) return;
  // A file far over the limit isn't read at all.
  const read = await Promise.all(files.map(async (f) => (f.size > LIMITS.bytes ? { name: f.name, big: true } : { name: f.name, text: await f.text().catch(() => null) })));
  let results;
  try {
    const kept = await importProcedures(read.filter((r) => !r.big));
    let k = 0;
    results = read.map((r) => (r.big ? { ok: false, text: `${[...String(r.name)].slice(0, 80).join('')} isn't kept: The file is over ${LIMITS.bytes} bytes` } : kept[k++]));
  } catch (e) { announce(`Couldn’t import: ${describeError(e)}`, { error: true }); return; }
  Object.assign(procUi, { imported: results, open: null });
  const bad = results.filter((r) => !r.ok).length;
  announce(results.map((r) => r.text).join('. '), { error: bad > 0 });
  context.act.render();
}

async function removeImportedProcedure(context, item) {
  if (!await confirmDialog({ title: `Remove ${item.doc.name} from this computer?`, text: 'Flows made from it keep their own copy of it. You can import the file again.', confirm: 'Remove it', danger: true })) return;
  try {
    await removeProcedure(item.id);
    if (procUi.open?.from === 'file' && procUi.open.id === item.id) procUi.open = null;
    announce(`Removed ${item.doc.name} from this computer`);
  } catch (e) { announce(describeError(e), { error: true }); }
  context.act.render();
  document.querySelector('[data-key="proc-import-btn"]')?.focus();
}

/**
 * Make a flow from a procedure: drafted by rule, saved on this computer and opened at its procedure panel. With
 * { assistant: true } the assistant starts on it at once, to ground it; without, focus goes to the panel.
 * guidance: the flow's guidance instead of the procedure's intro (the person's own description, for a procedure
 * written from it). Resolves whether the flow was made.
 */
export async function makeFlowFrom(context, item, { assistant = false, guidance = null } = {}) {
  const { data } = context;
  try {
    const ids = new Set((data.flows || []).map((f) => f.id));
    let id = `f-${item.doc.id}`;
    for (let n = 2; ids.has(id); n++) id = `f-${item.doc.id}-${n}`;
    const { flow, notes } = draftFromProcedure(item.doc, { fields: data.lib?.fields || {}, systems: data.procedureSystems || {}, from: item.from, id, at: new Date().toISOString() });
    // What the panel says about the draft is kept with it: it is about the draft as it was made.
    if (notes.length) flow.procedure.notes = notes;
    if (typeof guidance === 'string' && guidance.trim()) flow.guidance = guidance.slice(0, 5000);
    await updateFlows((list) => { list.push(flow); });
    await context.act.reload();
    Object.assign(procUi, { open: null, imported: null }, PANEL_STATE);
    const check = notes.filter((n) => n.code.startsWith('email-')).length;
    announce(`Made the flow ${flow.name} from ${item.from === DESCRIBED ? 'your description' : 'the procedure'}: ${plural(flow.pages.length, 'page')} and ${plural(Object.keys(flow.fields).length, 'field')}, none of it tested yet.${check ? ` Check ${check === 1 ? 'its email' : 'its emails'}: the panel says what.` : ''}`);
    await openFlowAt(context, { flowId: flow.id });
    await context.act.refresh();
    if (assistant) await startAssistant(context, flow);
    else document.querySelector('[data-key="proc-panel-title"]')?.focus();
    return true;
  } catch (e) { announce(`Couldn’t make a flow from it: ${describeError(e)}`, { error: true }); return false; }
}

function row(context, item, made) {
  const n = flattenSteps(item.doc).length;
  const key = `${item.from}-${item.id}`;
  return h('div', { class: 'fcard flow', 'data-key': `proc-${key}` },
    h('span', { class: 'nm' },
      Button({ variant: 'link', 'data-key': `proc-open-${key}`, onclick: () => { Object.assign(procUi, { open: { from: item.from, id: item.id }, imported: null }); context.act.render(); document.querySelector('[data-key="proc-back"]')?.focus(); } }, item.doc.name)),
    typeof item.doc.summary === 'string' && item.doc.summary ? h('span', { class: 'meta' }, item.doc.summary) : null,
    h('span', { class: 'meta' }, `${versionOf(item.doc)} · ${plural(n, 'step')}${item.warnings.length ? ` · ${plural(item.warnings.length, 'warning')}` : ''}${item.file ? ` · from ${item.file}` : ''}`),
    alreadyLine(context, item.id, made.get(item.id)),
    item.from === 'file' ? h('span', { class: 'acts' },
      Button({ icon: 'trash', variant: 'link-warning', size: 's', 'data-key': `proc-remove-${item.id}`, 'aria-label': `Remove ${item.doc.name} from this computer`, onclick: () => removeImportedProcedure(context, item) }, 'Remove')) : null);
}

// A list of procedures with each group's together (byGroup()): a group is a row that opens to show its procedures,
// and one with no group is a row as it is. While searching, a group with a match is open. scope tells the groups of
// one list from another's with the same id (a source's, those imported).
function groupedRows(context, items, made, scope) {
  const searching = !!procUi.search.trim();
  return byGroup(items).map((e) => {
    if (!e.group) return row(context, e.item, made);
    const key = `${scope}-${e.group.id}`;
    const open = searching || procUi.groups.has(key);
    const toggle = () => {
      if (procUi.groups.has(key)) procUi.groups.delete(key); else procUi.groups.add(key);
      context.act.render();
      focusKey(`proc-grp-${key}-toggle`);
    };
    const head = [
      h('span', { class: 'proc-grp-caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
      h('span', { class: 'nm' }, e.group.name),
      h('span', { class: 'meta' }, searching ? `${plural(e.items.length, 'procedure')} found` : plural(e.items.length, 'procedure')),
    ];
    return h('div', { class: 'stack proc-grp', style: 'gap:6px', 'data-key': `proc-grp-${key}` },
      // Searching shows every match, so a group can't be closed then.
      searching ? h('div', { class: 'fcard proc-grp-head', 'data-key': `proc-grp-${key}-head` }, head)
        : Button({ class: 'fcard proc-grp-head', 'data-key': `proc-grp-${key}-toggle`, 'aria-expanded': String(open), 'aria-controls': `proc-grp-${key}-list`, onclick: toggle }, head),
      open ? h('div', { class: 'stack proc-grp-list', style: 'gap:6px', id: `proc-grp-${key}-list` }, e.items.map((b) => row(context, b, made))) : null);
  });
}

function skippedNotice(context) {
  const problems = context.data.lib?.procedureProblems || [];
  if (!problems.length) return null;
  return h('div', { class: 'notice warn stack', style: 'gap:4px', 'data-key': 'proc-skipped' },
    Paragraph({}, h('b', {}, `${plural(problems.length, 'procedure or note', 'procedures or notes')} in your library ${problems.length === 1 ? 'was' : 'were'} skipped. `), 'The rest of the library is used. Ask its maintainer to fix:'),
    h('ul', { class: 'plain' }, problems.slice(0, 20).map((p) => h('li', {}, h('code', {}, p.path), `: ${p.errors?.[0] || 'it couldn’t be read'}`))),
    problems.length > 20 ? Paragraph({}, `and ${problems.length - 20} more`) : null);
}

function importedNotice() {
  if (!procUi.imported?.length) return null;
  return h('div', { class: 'stack', style: 'gap:4px', 'data-key': 'proc-import-results' },
    procUi.imported.map((r) => Paragraph({ class: `notice ${r.ok ? '' : 'bad'} small` }, r.text,
      r.ok && r.warnings?.length ? ` (${plural(r.warnings.length, 'warning')}: open it to read ${r.warnings.length === 1 ? 'it' : 'them'})` : '')));
}

// How many a search found, said once typing pauses: the line on screen changes with every key.
let foundTimer = null;
function sayFound() {
  clearTimeout(foundTimer);
  foundTimer = setTimeout(() => { const t = document.querySelector('[data-key="proc-found"]')?.textContent; if (t) announce(t); }, 500);
}

/** The Procedures tab. */
export function renderProcedures(context) {
  const { data } = context;
  const all = proceduresHere(context);
  const open = procUi.open && all.find((b) => b.from === procUi.open.from && b.id === procUi.open.id);
  if (open) return detail(context, open);
  procUi.open = null;
  const q = procUi.search.trim();
  const shown = all.filter((b) => !q || procedureMatches(b.doc, q, b.group?.name));
  const library = shown.filter((b) => b.from === 'library');
  const here = shown.filter((b) => b.from === 'file');
  const made = flowsByProcedure(context);
  const name = proceduresTabName(data, all);
  // Grouped by source when any has one, each under its source's name (those with none under Procedures).
  const groups = bySource(all.filter((b) => b.from === 'library'));
  const grouped = groups.some((g) => g.source);
  const libraryTitle = (title, n) => h('div', { class: 'sec-title' }, h('span', {}, `${title} · ${n}`));
  const found = q ? (shown.length ? `${plural(shown.length, 'procedure')} found` : `No procedure matches “${cut(q, 60)}”`) : '';
  const none = (text) => Paragraph({ muted: true }, text);
  return [
    h('div', { class: 'stack' },
      h('h2', { class: 'start-title', 'data-key': 'proc-title' }, name),
      Paragraph({ muted: true }, name === PROCEDURES ? 'Start with a procedure.' : `Start with a procedure from ${name}.`)),
    h('div', { class: 'row' },
      Button({ icon: 'upload', 'aria-label': 'Import a procedure', size: 's', 'data-key': 'proc-import-btn', onclick: () => document.getElementById('proc-import')?.click() }, 'Import…'),
      h('input', { type: 'file', id: 'proc-import', accept: '.json,application/json', multiple: true, hidden: true, 'aria-label': 'Procedure files to import', onchange: (e) => { const files = e.target.files; if (files?.length) importFiles(context, files); e.target.value = ''; } })),
    importedNotice(),
    h('div', { class: 'row', style: 'flex-wrap:nowrap' },
      h('label', { class: 'sr', for: 'proc-search' }, 'Search procedures'),
      h('input', { type: 'search', id: 'proc-search', 'data-key': 'proc-search', placeholder: 'Search by name, step, answer or value', value: procUi.search, oninput: (e) => { procUi.search = e.target.value; context.act.render(); sayFound(); } })),
    q ? Paragraph({ muted: true, 'data-key': 'proc-found' }, found) : null,
    grouped ? [
      skippedNotice(context),
      h('div', { class: 'stack', 'data-key': 'proc-library' }, groups.map((g) => {
        const items = g.items.filter((b) => library.includes(b));
        return h('div', { class: 'stack', style: 'gap:6px', 'data-key': g.source ? `proc-group-${g.source.id}` : 'proc-ungrouped' },
          libraryTitle(g.source?.name ?? PROCEDURES, items.length),
          items.length ? groupedRows(context, items, made, `lib-${g.source?.id ?? 'none'}`) : none('None of these match.'));
      })),
    ] : [
      libraryTitle('From your library', library.length),
      skippedNotice(context),
      library.length ? h('div', { class: 'stack', style: 'gap:6px', 'data-key': 'proc-library' }, groupedRows(context, library, made, 'lib'))
        : none(!data.lib ? 'No library connected. Connect one in Settings, or import a procedure from a file.' : q ? 'None of your library’s match.' : 'Your library has no procedures.'),
    ],
    h('div', { class: 'sec-title' }, h('span', {}, `On this computer · ${here.length}`), h('span', {}, 'imported from files')),
    here.length ? h('div', { class: 'stack', style: 'gap:6px', 'data-key': 'proc-here' }, groupedRows(context, here, made, 'file'))
      : none(q ? 'None imported on this computer match.' : 'None imported. Import one to try it before it is in the library.'),
    assistantNotes(context),
  ];
}

// ------------------------------------------------------------------ a procedure, read as its steps

function valueNames(doc) { return new Map((doc.values || []).map((v) => [v.id, v.name])); }

// What a step does besides its words: the system, the values it uses, the check, the email.
function stepDetails(doc, step, names) {
  const kind = kindOf(step);
  const own = KINDS[kind].keys;
  const sys = (doc.systems || []).find((s) => s.id === step.system);
  const list = (ids) => ids.map((id) => names.get(id) || id).join(', ');
  const out = [];
  if (Object.hasOwn(own, 'system') && sys) out.push(`On ${sys.name}`);
  if (Object.hasOwn(own, 'reads') && step.reads?.length) out.push(`Reads ${list(step.reads)}`);
  if (Object.hasOwn(own, 'fills') && step.fills?.length) out.push(`Fills ${list(step.fills)}`);
  if (Object.hasOwn(own, 'notes') && typeof step.notes === 'string') out.push(`Writes down ${list([step.notes])}`);
  if (Object.hasOwn(own, 'check') && isObj(step.check)) {
    out.push(checkWords(step.check, names));
  }
  if (Object.hasOwn(own, 'email') && isObj(step.email)) {
    for (const [k, label] of [['to', 'To'], ['cc', 'Cc'], ['subject', 'Subject']]) if (typeof step.email[k] === 'string' && step.email[k]) out.push(`${label}: ${step.email[k]}`);
  }
  return out;
}

export function stepsList(doc) {
  const names = valueNames(doc);
  const number = new Map(flattenSteps(doc).map(({ step }, i) => [step.id, i + 1]));
  const list = (steps, depth) => h('ol', { class: `plain stack${depth ? ' proc-branch' : ''}`, style: 'gap:8px' }, steps.map((s) => h('li', { class: 'stack', style: 'gap:2px', 'data-key': `proc-s-${s.id}` },
    h('span', {}, h('b', {}, `${number.get(s.id)}. `), h('span', { class: 'pill' }, kindLabel(s)), ' ', h('span', { style: 'white-space:pre-wrap' }, s.text)),
    stepDetails(doc, s, names).map((d) => h('span', { class: 'muted' }, d)),
    kindOf(s) === 'decide' ? s.answers.map((a) => h('div', { class: 'stack', style: 'gap:4px' },
      h('span', {}, h('b', {}, `If “${a.answer}”`)),
      a.steps?.length ? list(a.steps, depth + 1) : Paragraph({ muted: true, class: 'proc-branch' }, 'Nothing more: carry on.'))) : null)));
  return list(doc.steps, 0);
}

// ✦ Make a flow from this procedure: drafted by rule, then the assistant starts on it to ground it. When the
// assistant isn't offered, the button says why (with the way to Settings when that's where it is fixed), and the
// draft can still be made without it.
function makeButton(context, item) {
  const whyNot = assistantWhyNot(context);
  const toSettings = () => openSection(context, 'ai-setup');
  return h('div', { class: 'stack', style: 'gap:4px' },
    Button({ variant: 'magic', 'data-key': 'proc-make', style: 'align-self:flex-start', disabled: !!whyNot, 'aria-describedby': whyNot ? 'proc-make-why' : 'proc-make-what', onclick: () => makeFlowFrom(context, item, { assistant: true }) }, '✦ Make a flow from this procedure'),
    whyNot ? [
      Paragraph({ muted: true, id: 'proc-make-why', 'data-key': 'proc-make-why' }, `${whyNot.why}. `,
        whyNot.settings ? [Button({ variant: 'link', size: 's', 'data-key': 'proc-make-settings', onclick: toSettings }, 'Open Settings'), ', or '] : 'You can ',
        Button({ variant: 'link', size: 's', 'data-key': 'proc-make-by-rule', onclick: () => makeFlowFrom(context, item) }, 'make the draft without the assistant'), '.'),
    ] : h('span', { class: 'muted', id: 'proc-make-what' }, 'Drafts the flow, then the assistant helps you find each step on your systems. You see what it starts from before anything is sent.'));
}

function detail(context, item) {
  const { act } = context;
  const { doc } = item;
  const values = Array.isArray(doc.values) ? doc.values : [];
  const src = isObj(doc.source) ? doc.source : null;
  const url = typeof src?.url === 'string' && isWeb(src.url) ? src.url : '';
  return [
    Button({ icon: 'back', variant: 'link', size: 's', 'data-key': 'proc-back', style: 'align-self:flex-start', onclick: () => { procUi.open = null; act.render(); document.querySelector(`[data-key="proc-open-${item.from}-${item.id}"]`)?.focus(); } }, 'All procedures'),
    h('div', { class: 'card stack', style: 'gap:8px', 'data-key': 'proc-detail' },
      h('div', { class: 'ctx-head' }, h('span', { class: 'pill' }, 'Procedure'), h('h3', { style: 'margin:0' }, doc.name)),
      item.group ? Paragraph({ muted: true, 'data-key': 'proc-group-name' }, `In the group ${item.group.name}`) : null,
      typeof doc.summary === 'string' && doc.summary ? Paragraph({}, doc.summary) : null,
      typeof doc.intro === 'string' && doc.intro ? Paragraph({ style: 'white-space:pre-wrap', 'data-key': 'proc-intro' }, doc.intro) : null,
      item.warnings.length ? h('div', { class: 'notice warn stack', style: 'gap:4px', 'data-key': 'proc-warnings' },
        Paragraph({}, h('b', {}, `${plural(item.warnings.length, 'warning')}. `), 'It can still be used.'),
        h('ul', { class: 'plain' }, item.warnings.map((w) => h('li', {}, w)))) : null,
      alreadyLine(context, item.id, flowsByProcedure(context).get(item.id)),
      makeButton(context, item),
      src ? Paragraph({ 'data-key': 'proc-source' }, 'Written procedure: ', url ? h('code', { style: 'overflow-wrap:anywhere' }, url) : null,
        typeof src.updated === 'string' && src.updated ? `${url ? ', ' : ''}updated ${src.updated}` : '',
        url ? [' ', Button({ icon: 'external', variant: 'link', size: 's', 'data-key': 'proc-source-go', onclick: () => act.openUrl(url) }, 'Open it in this tab')] : null) : null),
    h('div', { class: 'card stack', 'data-key': 'proc-steps' }, h('h4', {}, 'Steps'), viewSwitch(context, 'proc'), asText(context) ? stepsList(doc) : procedureVisual(context, doc, `${item.from}-${item.id}`)),
    h('div', { class: 'card stack', 'data-key': 'proc-values' }, h('h4', {}, `Values · ${values.length}`),
      values.length ? h('ul', { class: 'plain stack', style: 'gap:4px' }, values.map((v) => h('li', {}, h('b', {}, v.name), h('span', { class: 'muted' }, ` · ${v.id}${v.type ? ` · ${v.type}` : ''}`),
        typeof v.note === 'string' && v.note ? h('span', { class: 'muted' }, ` · ${v.note}`) : null)))
        : Paragraph({ muted: true }, 'The procedure names no values: the flow’s fields are made on its pages.')),
  ];
}

// ------------------------------------------------------------------ the panel in a flow's overview

// The copies of the flow's procedure on this computer that differ from the one it keeps. The flow's own source
// (where its copy came from) first: when that one is the same, nothing is offered. The other source is offered
// only as a choice of its own, and only when the flow's source has no copy here or has a different one.
// { own: item | null, other: item | null }
function otherCopies(context, flow) {
  const b = flow.procedure;
  const copies = proceduresHere(context).filter((x) => x.id === b.id);
  const kept = isObj(b.doc) ? canonical(b.doc) : null;
  const differs = (x) => x && canonical(x.doc) !== kept;
  const own = copies.find((x) => x.from === b.from) || null;
  if (own && !differs(own)) return { own: null, other: null };
  const other = copies.find((x) => x.from !== b.from && differs(x) && (!own || canonical(x.doc) !== canonical(own.doc))) || null;
  return { own: differs(own) ? own : null, other };
}
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : String(JSON.stringify(v)));

const checkWords = (c, names) => `${names.get(c.value) || c.value} ${'below' in c ? `is less than ${c.below}` : 'above' in c ? `is more than ${c.above}` : `is “${c.equals}”`}`;
const valuesWords = (ids, names) => (Array.isArray(ids) && ids.length ? ids.map((id) => names.get(id) || id).join(', ') : 'none');
const quoted = (list) => list.map((t) => `“${t}”`).join(', ');

// One line for each part of a step that changed: the reader sees what a condition, rule or page may now be wrong about.
function stepChangeLines({ was: a, now: b, what, answers }, was, now) {
  const at = `Step ${b.id}`;
  const [na, nb] = [valueNames(was), valueNames(now)];
  const sys = (doc, id) => (doc.systems || []).find((x) => x.id === id)?.name || (typeof id === 'string' ? id : 'none');
  const say = {
    kind: () => `${at} is now ${kindLabel(b)}, was ${kindLabel(a)}`,
    text: () => `${at} has new words: “${a.text}” is now “${b.text}”`,
    answers: () => `${at}’s question has new answers: conditions on its field may not match.${answers.added.length ? ` New: ${quoted(answers.added)}.` : ''}${answers.removed.length ? ` Gone: ${quoted(answers.removed)}.` : ''}`,
    check: () => `${at} checks something else: ${isObj(b.check) ? checkWords(b.check, nb) : 'nothing'}, was ${isObj(a.check) ? checkWords(a.check, na) : 'nothing'}. A rule made from it may not match`,
    system: () => `${at} is on another system: ${sys(now, b.system)}, was ${sys(was, a.system)}`,
    reads: () => `${at} reads other values: ${valuesWords(b.reads, nb)}, was ${valuesWords(a.reads, na)}`,
    fills: () => `${at} fills other values: ${valuesWords(b.fills, nb)}, was ${valuesWords(a.fills, na)}`,
    notes: () => `${at} writes down another value: ${valuesWords([b.notes].filter(Boolean), nb)}, was ${valuesWords([a.notes].filter(Boolean), na)}`,
    email: () => `${at}’s email is different: check its page’s email`,
    place: () => `${at} is under another question or answer now`,
    other: () => `${at} is different in a way this version of Power Loader doesn’t show`,
  };
  return what.map((k) => say[k]());
}

function changesList(was, now) {
  const c = procedureChanges(was, now);
  if (!c.count) return Paragraph({ 'data-key': 'proc-changes-list' }, 'No step or value is different: only its other words are.');
  const lines = [
    ...c.steps.added.map((s) => `Step ${s.id} is new: ${s.text}`),
    ...c.steps.removed.map((s) => `Step ${s.id} is gone: ${s.text}`),
    ...c.steps.changed.flatMap((x) => stepChangeLines(x, was, now)),
    ...c.values.added.map((v) => `Value ${v.id} is new: ${v.name}`),
    ...c.values.removed.map((v) => `Value ${v.id} is gone: ${v.name}`),
    ...c.values.changed.map(({ was: a, now: b }) => `Value ${b.id} ${a.name !== b.name ? `is now called ${b.name}, was ${a.name}` : `is now ${b.type || 'text'}, was ${a.type || 'text'}`}`),
  ];
  return h('ul', { class: 'stack', style: 'gap:2px', 'data-key': 'proc-changes-list' }, lines.map((l) => h('li', {}, l)));
}

const SOURCE = { library: 'Your library', file: 'This computer, imported from a file,' };
// Where the flow's own procedure came from, after "came from", and what is missing when no copy is here.
const CAME = { library: ['your library', 'which doesn’t have it'], file: ['a file', 'which isn’t imported on this computer'], [DESCRIBED]: ['your description', ''] };
function versionNotice(context, flow) {
  const b = flow.procedure;
  const { own, other } = otherCopies(context, flow);
  if (!own && !other) return null;
  const keeps = b.doc ? (b.version ? `version ${b.version}` : 'a copy with no version') : 'no copy of it';
  const use = (copy) => async () => {
    try {
      await updateFlow(flow.id, (f) => { f.procedure = { ...f.procedure, doc: structuredClone(copy.doc), version: copy.doc.version || '', name: copy.doc.name, from: copy.from }; });
      procUi.changes = null;
      announce(`This flow now keeps ${versionOf(copy.doc)} of the procedure${copy.from === b.from ? '' : `, ${copy.from === 'library' ? 'from your library' : 'imported on this computer'}`}. Its new steps are listed as not in the flow yet.`);
    } catch (e) { announce(describeError(e), { error: true }); }
    await context.act.refresh();
    focusKey('proc-panel-title');
  };
  const block = (copy, first) => {
    const k = copy.from === 'library' ? 'library' : 'file';
    const sfx = first ? '' : `-${k}`;
    return [
      Paragraph({ 'data-key': `proc-newer-text${sfx}` }, first
        ? `${SOURCE[copy.from]} has ${versionOf(copy.doc)} of this procedure; this flow keeps ${keeps}.`
        : `${own ? 'Also: ' : ''}${SOURCE[copy.from]} has ${versionOf(copy.doc)} of a procedure with this id. The flow’s procedure came from ${(CAME[b.from] || CAME.library)[0]}${own || !(CAME[b.from] || CAME.library)[1] ? '' : `, ${(CAME[b.from] || CAME.library)[1]}`}: use this one only if it is the same procedure.`),
      isObj(b.doc) ? Button({ variant: 'link', size: 's', 'data-key': `proc-changes${sfx}`, 'aria-expanded': String(procUi.changes === k), style: 'align-self:flex-start', onclick: () => { procUi.changes = procUi.changes === k ? null : k; context.act.render(); } }, 'What changed') : null,
      isObj(b.doc) && procUi.changes === k ? changesList(b.doc, copy.doc) : null,
      Button({ size: 's', 'data-key': `proc-use-version${sfx}`, style: 'align-self:flex-start', onclick: use(copy) }, first ? 'Use this version' : `Use ${copy.from === 'library' ? 'the library’s' : 'the imported one'}`),
    ];
  };
  return h('div', { class: 'notice warn stack', style: 'gap:6px', 'data-key': 'proc-newer' },
    own ? block(own, true) : null,
    other ? block(other, false) : null,
    Paragraph({}, 'Nothing in the flow changes by itself.'));
}

// A procedure written from a description is kept only in its flow (a flow file carries no copy of it): saved
// as a file, it can be imported on another computer or given to whoever keeps the library.
function saveProcedureButton(doc) {
  return Button({
    variant: 'link', size: 's', 'data-key': 'proc-save-described', style: 'align-self:flex-start',
    onclick: () => saveFile(`${doc.id}.json`, JSON.stringify(doc, null, 2)).then(() => announce('Procedure saved'), (e) => announce(describeError(e), { error: true })),
  }, 'Save these steps as a procedure file');
}

const ORDER = ['email-recipient', 'email-who', 'email-placeholder', 'email-blank'];
function notesSection(context, flow) {
  const notes = Array.isArray(flow.procedure.notes) ? flow.procedure.notes.filter((n) => isObj(n) && typeof n.text === 'string') : [];
  if (!notes.length) return null;
  const rank = (n) => (ORDER.includes(n.code) ? ORDER.indexOf(n.code) : ORDER.length);
  const pageFor = (sid) => flow.pages.find((p) => Array.isArray(p.procedure) && p.procedure.includes(sid));
  // Dealt with: gone from the list, and focus on the next note, or the panel's heading after the last.
  const dismiss = async (n) => {
    const at = sorted.indexOf(n);
    try {
      await updateFlow(flow.id, (f) => { if (!dismissNote(f, n)) throw new Error('That note isn’t there any more'); });
      announce('Dismissed the note');
    } catch (e) { announce(describeError(e), { error: true }); }
    await context.act.refresh();
    if (at < 0 || !focusKey(`proc-note-${Math.min(at, sorted.length - 2)}-dismiss`)) focusKey('proc-panel-title');
  };
  const sorted = [...notes].sort((a, b) => rank(a) - rank(b));
  return h('div', { class: 'stack', style: 'gap:6px', 'data-key': 'proc-notes' },
    h('h4', {}, 'Check these'),
    h('ul', { class: 'plain stack', style: 'gap:6px' }, sorted.map((n, i) => {
      const p = n.step && pageFor(n.step);
      return h('li', { class: `notice ${ORDER.includes(n.code) ? 'warn' : ''} stack`, style: 'gap:4px', 'data-key': `proc-note-${i}`, 'data-code': n.code },
        h('span', {}, n.text),
        h('div', { class: 'row', style: 'gap:12px' },
          p ? Button({ icon: 'external', variant: 'link', size: 's', 'data-key': `proc-note-${i}-open`, 'aria-label': `Open the page ${p.name}`, onclick: () => openFlowAt(context, { flowId: flow.id, pageId: p.id }) }, 'Open its page') : null,
          Button({ icon: 'close', variant: 'link', size: 's', 'data-key': `proc-note-${i}-dismiss`, 'aria-label': `Dismiss: ${cut(n.text, 80)}`, onclick: () => dismiss(n) }, 'Dismiss')));
    })));
}

// Where a step is in the flow, in words, with a link to its page.
// A page drafted from a step is named from its words: that name isn't shown again under the step's own words (they
// are shown whole above it). A page renamed since is shown by its name. Never in the button, which says Open.
const drafted = (p, text) => { const name = String(p.name || '').replace(/…$/, '').trim(); return !!name && String(text || '').replace(/\s+/g, ' ').trim().startsWith(name); };
function placeLine(context, flow, stepId, place, text) {
  const page = (id) => pageOf(flow, id);
  const open = (p) => [
    drafted(p, text) ? null : [h('b', {}, p.name), ' '],
    Button({ icon: 'external', variant: 'link', size: 's', 'data-key': `proc-go-${stepId}-${p.id}`, 'aria-label': `Open the page ${p.name}`, onclick: () => openFlowAt(context, { flowId: flow.id, pageId: p.id }) }, 'Open'),
  ];
  const label = (key) => flow.fields[key]?.label || key;
  if (place.type === 'page') return [`${ROLES[page(place.pageId).role]}: `, open(page(place.pageId)), place.condition ? h('span', { class: 'pill warn', 'data-key': `proc-condition-${stepId}` }, place.condition === 'lost' ? 'Always needed: its question’s field is gone' : 'Its condition isn’t the procedure’s answer') : null];
  if (place.type === 'instructions') return [drafted(page(place.pageId), text) ? 'In the instructions of its page ' : 'In the instructions of ', open(page(place.pageId))];
  if (place.type === 'field') return `Field: ${label(place.key)}`;
  if (place.type === 'rule') return `Rule on ${label(place.key)}, on ${place.pageIds.map((id) => page(id)?.name).filter(Boolean).join(', ')}`;
  return null;
}

async function changeFlow(context, flow, fn, done, focus) {
  try {
    const out = await updateFlow(flow.id, fn);
    announce(typeof done === 'function' ? done(out) : done);
  } catch (e) { announce(describeError(e), { error: true }); }
  await context.act.refresh();
  // The step's row, or the list's heading when the row isn't listed now (only those not in the flow yet).
  if (focus) (document.querySelector(`[data-key="${focus}"]`) || document.querySelector('[data-key="proc-steps-title"]'))?.focus();
}

function makeForm(context, flow, step, number) {
  const { data } = context;
  const options = makeOptions(step, flow);
  const as = options.some((o) => o.as === procUi.makeAs) ? procUi.makeAs : options[0].as;
  const key = `proc-make-${step.id}`;
  const pages = flow.pages.filter((p) => !p.parent);
  const make = () => {
    const pageId = as === 'line' ? document.querySelector(`[data-key="${key}-page"]`)?.value : null;
    Object.assign(procUi, { making: null, makeAs: null });
    return changeFlow(context, flow, (f) => makeStep(f, step.id, as, { fields: data.lib?.fields || {}, systems: data.procedureSystems || {}, pageId }).text, (text) => text, `proc-step-${step.id}`);
  };
  return h('fieldset', { class: 'stack', style: 'gap:6px;border-left:3px solid var(--magic);padding-left:8px', 'data-key': key },
    h('legend', {}, `Make step ${number} into`),
    options.map((o) => h('label', { class: 'check' },
      h('input', { type: 'radio', name: key, value: o.as, 'data-key': `${key}-${o.as}`, checked: o.as === as, onchange: () => { procUi.makeAs = o.as; context.act.render(); } }),
      h('span', {}, o.label))),
    as === 'line' ? h('label', { class: 'field' }, 'Which page',
      h('select', { 'data-key': `${key}-page` }, pages.map((p) => h('option', { value: p.id }, `${p.name} (${ROLES[p.role].toLowerCase()})`)))) : null,
    h('div', { class: 'row' },
      Button({ variant: 'primary', size: 's', 'data-key': `${key}-go`, onclick: make }, 'Make it'),
      Button({ variant: 'link', size: 's', 'data-key': `${key}-cancel`, onclick: () => { Object.assign(procUi, { making: null, makeAs: null }); context.act.render(); document.querySelector(`[data-key="proc-make-open-${step.id}"]`)?.focus(); } }, 'Cancel')));
}

function stepRow(context, flow, { s, step, number }, questions) {
  const making = procUi.making === s.id;
  const when = s.path.map((x) => `“${questions.get(x.step)}” is “${x.answer}”`).join(' and ');
  const controls = !s.place ? [
    h('span', { class: 'pill warn' }, 'Not in the flow yet'),
    Button({ variant: 'link', size: 's', 'data-key': `proc-make-open-${s.id}`, 'aria-expanded': String(making), onclick: () => { Object.assign(procUi, { making: making ? null : s.id, makeAs: null }); context.act.render(); } }, 'Make it…'),
    Button({ variant: 'link', size: 's', 'data-key': `proc-not-needed-${s.id}`, onclick: () => changeFlow(context, flow, (f) => setNotNeeded(f, s.id, true), `Step ${number} marked as not needed`, `proc-step-${s.id}`) }, 'Not needed'),
  ] : s.place.type === 'notNeeded' ? [
    h('span', { class: 'pill' }, 'Not needed'),
    Button({ variant: 'link', size: 's', 'data-key': `proc-needed-${s.id}`, onclick: () => changeFlow(context, flow, (f) => setNotNeeded(f, s.id, false), `Step ${number} is needed after all: it isn’t in the flow yet`, `proc-step-${s.id}`) }, 'Needed after all'),
  ] : [h('span', {}, placeLine(context, flow, s.id, s.place, step.text))];
  return h('li', { class: `stack${s.path.length ? ' proc-branch' : ''}`, style: `gap:2px;margin-left:${Math.min(s.path.length, 5) * 8}px`, 'data-key': `proc-step-${s.id}`, tabindex: '-1' },
    h('span', { class: 'proc-text' }, h('b', {}, `${number}. `), h('span', { class: 'pill' }, kindLabel(step)), ' ', step.text),
    when ? h('span', { class: 'muted' }, `Only when ${when}`) : null,
    h('div', { class: 'row', style: 'gap:8px' }, controls),
    making ? makeForm(context, flow, step, number) : null);
}

// A value's field and whether it is bound: as the assistant or the person bound it, typed by the caseworker, or
// found on a page that is made; otherwise not yet.
function valueState(flow, v) {
  if (!v.key) return ['warn', 'No field in the flow'];
  if (v.bound) return flow.fields[v.key]?.bound?.by === 'ai' ? ['warn', '✓ Bound by the assistant · check this'] : ['ok', '✓ Bound'];
  const f = flow.fields[v.key];
  if (f.manual) return ['ok', '✓ Typed by the caseworker'];
  const on = flow.pages.filter((p) => (p.role === 'input' && p.draft && keysOf(p).includes(v.key)) || (p.role === 'scan' && readsOf(p).some((r) => r.key === v.key)));
  return on.length ? ['ok', `✓ Found on ${on.map((p) => p.name).join(', ')}`] : ['warn', 'Not found on a page yet'];
}

/** The steps not in the flow yet, from the validateFlow() warning: the panel lists only those, and has focus. */
export function showMissingSteps(context) {
  procUi.missingOnly = true;
  context.act.render();
  document.querySelector('[data-key="proc-steps-title"]')?.focus();
}

/** The procedure panel in a flow's overview: where every step and value of its procedure is in the flow. */
export function procedurePanel(context, flow) {
  const b = flow.procedure;
  if (!isObj(b)) return null;
  if (procUi.flowId !== flow.id) Object.assign(procUi, PANEL_STATE, { flowId: flow.id });
  const doc = isObj(b.doc) ? b.doc : null;
  const head = [
    h('h3', { id: 'proc-panel-title', 'data-key': 'proc-panel-title', tabindex: '-1', style: 'margin:0' }, b.from === DESCRIBED ? 'Steps from your description' : `From the procedure ${b.name || b.id}`),
    Paragraph({ muted: true }, b.from === DESCRIBED
      ? 'The ✦ assistant drafted these steps from your description, and the flow’s pages from them: make each page on its real system and test it.'
      : `${b.version ? `Version ${b.version}, ` : ''}${b.from === 'file' ? 'imported from a file' : 'from your library'}. Drafted by rule: make each page on its real system and test it.`),
    b.from === DESCRIBED && isObj(b.doc) ? saveProcedureButton(b.doc) : null,
    versionNotice(context, flow),
    assistantButton(context, flow),
  ];
  if (!doc) {
    return h('section', { class: 'card stack', 'aria-labelledby': 'proc-panel-title', 'data-key': 'proc-panel' }, head,
      Paragraph({ 'data-key': 'proc-no-copy' }, 'This flow keeps no copy of its procedure (a flow file doesn’t carry one), so where its steps are can’t be shown. Import the procedure, or use the library’s, to see them.'));
  }
  const cov = coverage(flow, doc);
  const flat = flattenSteps(doc);
  const questions = new Map(flat.map(({ step }) => [step.id, step.text]));
  const rows = cov.steps.map((s, i) => ({ s, step: flat[i].step, number: i + 1 })).filter(({ s }) => !procUi.missingOnly || !s.place);
  return h('section', { class: 'card stack', 'aria-labelledby': 'proc-panel-title', 'data-key': 'proc-panel' }, head,
    notesSection(context, flow),
    systemsEditor(context, doc, flow),
    h('div', { class: 'stack', style: 'gap:6px' },
      h('div', { class: 'row between' },
        h('h4', { 'data-key': 'proc-steps-title', tabindex: '-1', style: 'margin:0' }, `Steps · ${cov.missing ? `${cov.missing} not in the flow yet` : 'all in the flow'}`),
        Button({ variant: 'link', size: 's', 'data-key': 'proc-missing-only', 'aria-pressed': String(procUi.missingOnly), onclick: () => { procUi.missingOnly = !procUi.missingOnly; context.act.render(); } }, 'Only those not in the flow yet')),
      rows.length ? h('ol', { class: 'plain stack', style: 'gap:8px', 'data-key': 'proc-panel-steps' }, rows.map((r) => stepRow(context, flow, r, questions)))
        : Paragraph({ muted: true }, 'Every step is in the flow, or marked as not needed.')),
    h('div', { class: 'stack', style: 'gap:6px', 'data-key': 'proc-panel-values' },
      h('h4', { style: 'margin:0' }, 'Values'),
      cov.values.length ? h('ul', { class: 'plain stack', style: 'gap:4px' }, cov.values.map((v) => {
        const [tone, state] = valueState(flow, v);
        return h('li', { class: 'row between', 'data-key': `proc-value-${v.id}` },
          h('span', { style: 'overflow-wrap:anywhere' }, h('b', {}, v.name), v.key ? ` · field ${flow.fields[v.key].label}` : ''),
          h('span', { class: `pill ${tone}`, style: 'white-space:normal' }, state));
      })) : Paragraph({ muted: true }, 'The procedure names no values.')));
}

/** What the procedure said to check about an email step, for its editor. */
export function emailNotes(flow, page) {
  const notes = Array.isArray(flow.procedure?.notes) ? flow.procedure.notes : [];
  const ids = Array.isArray(page.procedure) ? page.procedure : [];
  const mine = notes.filter((n) => isObj(n) && ORDER.includes(n.code) && ids.includes(n.step) && typeof n.text === 'string');
  if (!mine.length) return null;
  return h('div', { class: 'notice warn stack', style: 'gap:4px', 'data-key': 'fl-em-procedure' },
    h('b', {}, 'From the procedure: check before you use it'),
    mine.map((n) => h('span', {}, n.text)));
}
