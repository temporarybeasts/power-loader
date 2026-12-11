// Starting a flow, after New flow: numbered steps in place of the list of flows. Every step is listed, each
// with its number in a circle: the step in hand open under its heading, those done with what was chosen and
// Change, those to come greyed.
//   1. Start from your library, when it has procedures or forms (or procedures are imported): a written
//      procedure, drafted by rule with the assistant then starting on it, or a form, copied with its templates;
//      or Continue without one. Each list is folded, and shown five at a time.
//   2. Name the flow, then ✦ Describe it to the assistant or Build it manually (an empty flow, as before).
//   3. ✦ The description: the AI turns it into steps for the person to check, then the flow is drafted from them
//      and the assistant starts, as for a procedure. Steps 2 and 3 don't say "procedure": the person asked for a
//      flow, not for one.
// Everything from a procedure, a library or the AI reaches the page only as text nodes.
import { openSection } from './settings.js';
import { h, plural, announce, draftInput, clearDraft } from '../ui/dom.js';
import { openDialog } from '../ui/dialog.js';
import { DESCRIBED, bySource, flattenSteps, procedureMatches, startLabel } from '../lib/procedures.js';
import { DESCRIPTION_CHARS } from '../lib/ai/tasks.js';
import { runAi } from './privacy.js';
import { assistantWhyNot } from './assistant.js';
import { makeFlowFrom, proceduresHere, stepsList } from './procedures.js';
import { asText, procedureVisual, viewSwitch } from './visualise.js';
import { makeFlowFromForm, startNewFlow } from './flows.js';
import { Button, Paragraph, Section, Tag } from '../ui/components.js';

// step: 'library' | 'name' | 'describe'; null when New flow hasn't been pressed. skipped: step 1 was skipped.
// open: the folded lists open in step 1 ('procedures', 'forms'); page: each list's page, from 0.
export const startUi = { step: null, name: '', description: '', filter: '', skipped: false, open: new Set(), page: {} };
// More procedures and forms than this, and step 1 gets a box to narrow them.
const FILTER_FROM = 8;
// Procedures or forms shown at a time in step 1.
const PAGE_SIZE = 5;
const cut = (s, n = 120) => { const t = String(s ?? '').trim().replace(/\s+/g, ' '); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const focusKey = (key) => { const el = document.querySelector(`[data-key="${key}"]`); el?.focus(); return !!el; };
const fold = (s) => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

const reset = () => {
  Object.assign(startUi, { step: null, name: '', description: '', filter: '', skipped: false, open: new Set(), page: {} });
  clearDraft('fl-start-name');
  clearDraft('fl-start-describe');
};
const formsOf = (context) => Object.values(context.data.lib?.forms || {}).sort((a, b) => a.name.localeCompare(b.name));
// The steps there are: step 1 only when there is something to start from.
const stepsHere = (context) => [...(proceduresHere(context).length || formsOf(context).length ? ['library'] : []), 'name', 'describe'];

function go(context, step) {
  startUi.step = step;
  context.act.render();
  // Where there is something to type, there; else the step's heading, so its question is read first.
  focusKey({ name: 'fl-start-name', describe: 'fl-start-describe' }[step] || 'fl-start-title');
}

/** New flow: the first step. */
export function openStart(context) {
  reset();
  go(context, stepsHere(context)[0]);
}

/**
 * New flow pressed: with a case open, the case is closed first (one case at a time, and the ✦ assistant does nothing
 * while one is open), so no step stops half way for it. Discarded here, the steps follow; to finish it, the person
 * goes to the case.
 */
export function pressNewFlow(context) {
  if (!context.data.case) { openStart(context); return; }
  openDialog({
    title: 'Close the open case first',
    body: (dlg) => [
      Paragraph({}, 'A new flow can’t be made while a case is open. Finish the case, or discard it.'),
      h('div', { class: 'actions' },
        Button({ 'data-key': 'fl-new-keep', onclick: () => dlg.close() }, 'Keep the case'),
        Button({ 'data-key': 'fl-new-to-case', onclick: async () => { dlg.close(); await context.act.setMode('casework'); } }, 'Go to the case'),
        Button({ icon: 'trash', variant: 'warning', 'data-key': 'fl-new-discard', onclick: () => { dlg.close(); context.act.discard({ then: () => openStart(context) }); } }, 'Discard it…')),
    ],
  });
}

function cancel(context) {
  reset();
  context.act.render();
  focusKey('fl-new');
}

/** The steps, in place of the list of flows; null when New flow hasn't been pressed. */
export function startView(context) {
  if (!startUi.step) return null;
  const steps = stepsHere(context);
  if (!steps.includes(startUi.step)) startUi.step = steps[0];
  const at = steps.indexOf(startUi.step);
  const titles = { library: libraryTitle(context), name: 'Name the flow', describe: '✦ Describe it to the assistant' };
  const done = { library: startUi.skipped ? 'None' : '', name: startUi.name.trim() };
  return h('section', { class: 'stack', 'aria-labelledby': 'fl-start-head', 'data-key': 'fl-start' },
    h('div', { class: 'row between' },
      h('h2', { class: 'start-title', id: 'fl-start-head', style: 'margin:0' }, 'New flow'),
      Button({ variant: 'link', size: 's', 'data-key': 'fl-start-cancel', onclick: () => cancel(context) }, 'Cancel')),
    h('ol', { class: 'pl-stepper', 'data-key': 'fl-start-steps-list' }, steps.map((step, i) => {
      const state = i < at ? 'done' : i === at ? 'current' : 'todo';
      const where = `Step ${i + 1} of ${steps.length}${state === 'done' ? ', done' : state === 'todo' ? ', to come' : ''}: `;
      return h('li', { class: `pl-step is-${state}`, 'aria-current': state === 'current' ? 'step' : undefined, 'data-key': `fl-start-step-${step}` },
        h('span', { class: 'pl-step-num', 'aria-hidden': 'true' }, String(i + 1)),
        h('div', { class: 'pl-step-body stack' },
          state === 'current'
            ? h('h3', { class: 'pl-step-title', id: 'fl-start-title', 'data-key': 'fl-start-title', tabindex: '-1' }, h('span', { class: 'sr' }, where), titles[step])
            : h('h3', { class: 'pl-step-title' }, h('span', { class: 'sr' }, where), titles[step]),
          state === 'current' ? (step === 'library' ? libraryStep(context) : step === 'name' ? nameStep(context) : describeStep(context)) : null,
          state === 'done' ? h('div', { class: 'row between' },
            h('span', { class: 'muted', 'data-key': `fl-start-done-${step}` }, done[step] || ''),
            Button({ variant: 'link', size: 's', 'data-key': `fl-start-change-${step}`, 'aria-label': `Change: ${titles[step]}`, onclick: () => go(context, step) }, 'Change')) : null,
          state === 'todo' && step === 'describe' ? h('span', { class: 'muted' }, 'If you choose the assistant') : null));
    })));
}

// ------------------------------------------------------------------ 1. your library, or skip

function libraryTitle(context) {
  const all = proceduresHere(context);
  const library = all.filter((b) => b.from === 'library');
  if (formsOf(context).length && all.length) return 'Start from your library?';
  if (formsOf(context).length) return 'Start from a library form?';
  // Named after where they come from: Start from a procedure in Ocelot or Leopard?
  return `${startLabel(library, all.length - library.length).label}?`;
}

function libraryStep(context) {
  const all = proceduresHere(context);
  const library = all.filter((b) => b.from === 'library');
  const imported = all.filter((b) => b.from === 'file');
  const forms = formsOf(context);
  const q = startUi.filter.trim();
  const words = fold(q).split(/\s+/).filter(Boolean);
  const shown = (list) => (q ? list.filter((b) => procedureMatches(b.doc, q)) : list);
  const formsShown = forms.filter((f) => words.every((w) => fold(`${f.name} ${f.id}`).includes(w)));
  const whyNot = assistantWhyNot(context);
  const groups = [
    ...bySource(library).map((g) => ({ key: g.source?.id || 'library', title: g.source?.name || 'Your library', items: shown(g.items) })),
    ...(imported.length ? [{ key: 'imported', title: 'Imported on this computer', items: shown(imported) }] : []),
  ];
  const found = groups.reduce((n, g) => n + g.items.length, 0) + formsShown.length;
  const without = all.length ? 'Continue without a procedure' : 'Continue without a form';
  // Folded to a line each: open while a filter is typed, so what it found shows.
  const section = (key, title, count, ...body) => Section({
    'data-key': `fl-start-${key}`, title, status: Tag({}, String(count)), open: !!q || startUi.open.has(key),
    ontoggle: (e) => { if (q) return; if (e.target.open) startUi.open.add(key); else startUi.open.delete(key); },
  }, ...body);
  return [
    Paragraph({}, all.length && forms.length ? 'Start from a written procedure or a form your library has.'
      : all.length ? 'If there’s a written procedure for this work, start from it.'
        : 'Start from a form your library has.'),
    Button({ variant: 'primary', 'data-key': 'fl-start-skip', style: 'align-self:flex-start', onclick: () => { startUi.skipped = true; go(context, 'name'); } }, without),
    all.length + forms.length > FILTER_FROM ? [
      h('label', { class: 'sr', for: 'fl-start-filter' }, 'Narrow the list'),
      h('input', { type: 'search', id: 'fl-start-filter', 'data-key': 'fl-start-filter', placeholder: 'Narrow the list', value: startUi.filter, oninput: (e) => { startUi.filter = e.target.value; startUi.page = {}; context.act.render(); } }),
      q ? Paragraph({ muted: true, 'data-key': 'fl-start-found' }, found ? `${plural(found, 'match', 'matches')}` : `Nothing matches “${cut(q, 60)}”`) : null,
    ] : null,
    all.length ? section('procedures', 'Written procedures', groups.reduce((n, g) => n + g.items.length, 0),
      Paragraph({ muted: true, style: 'margin:0' }, whyNot
        ? `The flow’s pages are drafted from its steps. ${whyNot.why}, so the assistant won’t help with the rest.`
        : 'The flow’s pages are drafted from its steps, then the ✦ assistant helps you find each one on your systems.'),
      groups.map((g) => (g.items.length ? h('div', { class: 'stack', style: 'gap:6px', 'data-key': `fl-start-group-${g.key}` },
        h('div', { class: 'row between' }, h('b', {}, g.title), h('span', { class: 'muted' }, plural(g.items.length, 'procedure'))),
        paged(context, `group-${g.key}`, g.items, (b) => procedureRow(context, b, whyNot), g.title)) : null))) : null,
    forms.length ? section('forms', 'Library forms', formsShown.length,
      Paragraph({ muted: true, style: 'margin:0' }, 'Copies the form, its template and the templates of the pages that read its fields. Change it here; the library isn’t changed.'),
      formsShown.length ? paged(context, 'forms', formsShown, (f) => formRow(context, f), 'library forms') : null) : null,
  ];
}

// A list in pages of PAGE_SIZE, with Previous and Next under it when there is more than one page.
function paged(context, key, items, row, what) {
  const pages = Math.ceil(items.length / PAGE_SIZE);
  const at = Math.min(startUi.page[key] || 0, pages - 1);
  const to = (n) => { startUi.page[key] = n; context.act.render(); focusKey(`fl-start-page-${key}`); };
  return [
    h('ul', { class: 'plain stack', style: 'gap:6px' }, items.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE).map(row)),
    pages > 1 ? h('nav', { class: 'row between', 'aria-label': `Pages of ${what}`, 'data-key': `fl-start-pager-${key}` },
      Button({ size: 's', 'data-key': `fl-start-prev-${key}`, disabled: at === 0, onclick: () => to(at - 1) }, 'Previous'),
      h('span', { class: 'muted', 'data-key': `fl-start-page-${key}`, tabindex: '-1', 'aria-live': 'polite' }, `${at * PAGE_SIZE + 1}–${Math.min((at + 1) * PAGE_SIZE, items.length)} of ${items.length}`),
      Button({ size: 's', 'data-key': `fl-start-next-${key}`, disabled: at === pages - 1, onclick: () => to(at + 1) }, 'Next')) : null,
  ];
}

function procedureRow(context, item, whyNot) {
  const key = `${item.from}-${item.id}`;
  return h('li', { class: 'card stack', style: 'gap:4px;padding:10px 12px', 'data-key': `fl-start-proc-${key}` },
    h('b', {}, item.doc.name),
    typeof item.doc.summary === 'string' && item.doc.summary ? h('span', {}, item.doc.summary) : null,
    h('div', { class: 'row between' },
      h('span', { class: 'muted' }, plural(flattenSteps(item.doc).length, 'step')),
      // With the assistant, Use this starts it: marked ✦ as every button that sends to the AI is.
      Button({
        size: 's', variant: whyNot ? 'secondary' : 'magic', 'data-key': `fl-start-use-${key}`, 'aria-label': `Start from ${item.doc.name}${whyNot ? '' : ' with the assistant'}`,
        onclick: async () => { if (await makeFlowFrom(context, item, { assistant: !whyNot })) reset(); },
      }, whyNot ? 'Use this' : '✦ Use this')));
}

function formRow(context, form) {
  return h('li', { class: 'card stack', style: 'gap:4px;padding:10px 12px', 'data-key': `fl-start-form-${form.id}` },
    h('b', {}, form.name),
    h('div', { class: 'row between' },
      h('span', { class: 'muted' }, `Version ${form.version}`),
      Button({
        size: 's', 'data-key': `fl-start-use-form-${form.id}`, 'aria-label': `Start from the form ${form.name}`,
        onclick: async () => { if (await makeFlowFromForm(context, form.id)) reset(); },
      }, 'Use this')));
}

// ------------------------------------------------------------------ 2. the name, then how to build it

function nameStep(context) {
  const whyNot = assistantWhyNot(context);
  const named = !!startUi.name.trim();
  const toSettings = () => openSection(context, 'ai-setup');
  return [
    h('label', { class: 'field', for: 'fl-start-name' }, 'Name',
      h('span', { class: 'hint' }, 'What the work is, as caseworkers would know it: Rent arrears help.'),
      draftInput('fl-start-name', { id: 'fl-start-name', maxlength: 80, value: startUi.name, oninput: (e) => { const was = !!startUi.name.trim(); startUi.name = e.target.value; if (was !== !!e.target.value.trim()) context.act.render(); } })),
    h('h4', { style: 'margin:4px 0 0' }, 'How do you want to build it?'),
    h('div', { class: 'card stack', style: 'gap:6px', 'data-key': 'fl-start-ai' },
      Button({ variant: 'magic', 'data-key': 'fl-start-describe-go', style: 'align-self:flex-start', disabled: !!whyNot || !named, 'aria-describedby': 'fl-start-ai-what', onclick: () => go(context, 'describe') }, '✦ Describe it to the assistant'),
      Paragraph({ muted: true, id: 'fl-start-ai-what', style: 'margin:0' }, whyNot
        ? [`${whyNot.why}. `, whyNot.settings ? Button({ variant: 'link', size: 's', 'data-key': 'fl-start-settings', onclick: toSettings }, 'Open Settings') : null]
        : named ? 'Tell it how the work is done, in your own words. It drafts the flow’s steps for you to check, then helps you find each one on your systems.'
          : 'Name the flow first.')),
    h('div', { class: 'card stack', style: 'gap:6px', 'data-key': 'fl-start-manual-box' },
      Button({ 'data-key': 'fl-start-manual', style: 'align-self:flex-start', 'aria-describedby': 'fl-start-manual-what', onclick: () => manually(context) }, 'Build it manually'),
      Paragraph({ muted: true, id: 'fl-start-manual-what', style: 'margin:0' }, 'Start with an empty flow and add its forms and pages yourself.')),
  ];
}

async function manually(context) {
  const name = startUi.name.trim();
  reset();
  await startNewFlow(context, { name });
}

// ------------------------------------------------------------------ 3. ✦ described to the assistant

function describeStep(context) {
  const ready = !!startUi.description.trim() && !context.aiBusy;
  return [
    h('label', { class: 'field', for: 'fl-start-describe' }, 'How is the work done?',
      h('span', { class: 'hint' }, 'In your own words, in order: the systems you use, what you look up on each, the checks and decisions you make, and the form or email at the end.')),
    draftInput('fl-start-describe', { id: 'fl-start-describe', rows: 10, maxlength: DESCRIPTION_CHARS, value: startUi.description, oninput: (e) => { const was = !!startUi.description.trim(); startUi.description = e.target.value; if (was !== !!e.target.value.trim()) context.act.render(); } }, 'textarea'),
    Button({ variant: 'magic', 'data-key': 'fl-start-send', style: 'align-self:flex-start', disabled: !ready, 'aria-describedby': 'fl-start-send-what', onclick: () => describe(context) },
      context.aiBusy ? [h('span', { class: 'spinner' }), ' Waiting for the assistant…'] : '✦ Send to the assistant'),
    Paragraph({ muted: true, id: 'fl-start-send-what', style: 'margin:0' }, 'Sends the name and your description. You see exactly what will be sent first, and check the steps it drafts before anything is made.'),
  ];
}

async function describe(context) {
  const name = startUi.name.trim();
  const description = startUi.description.trim();
  if (!name || !description) return;
  const ai = { ...context, lib: context.data.lib || { fields: {} } };
  await runAi(ai, 'procedure', { name, description }, async (out) => { review(context, out, { description }); });
}

// The drafted steps in the dialog: visualised, or as text, as the person chooses everywhere. The dialog draws
// itself, so a choice made here (the switch, a step on the graph) redraws the dialog.
function reviewSteps(context, dlg, doc) {
  const here = { ...context, act: { ...context.act, render: () => dlg.refresh() } };
  return [viewSwitch(here, 'review'), asText(here) ? stepsList(doc) : procedureVisual(here, doc, 'review')];
}

// The steps the AI drafted, for the person to check. Used, the flow is drafted from them by rule and the assistant
// starts; the flow's guidance is their own description. An answer that can't be used never is.
function review(context, out, { description }) {
  const { doc, errors, warnings, notes } = out;
  const count = errors.length ? 0 : flattenSteps(doc).length;
  announce(errors.length ? 'The assistant’s steps couldn’t be used' : `The assistant drafted ${plural(count, 'step')}. Check them before you use them.`);
  openDialog({
    title: errors.length ? '✦ The assistant couldn’t draft usable steps' : `✦ Check the steps for ${doc.name}`,
    wide: true,
    body: (dlg) => (errors.length ? [
      Paragraph({}, 'What came back can’t be made into a flow, so nothing was made:'),
      h('ul', { 'data-key': 'fl-start-errors' }, errors.slice(0, 5).map((e) => h('li', {}, e))),
      Paragraph({ muted: true }, 'Try again, perhaps with one step a line, or build the flow manually.'),
      h('div', { class: 'actions' },
        Button({ 'data-key': 'fl-start-review-manual', onclick: () => { dlg.close(); manually(context); } }, 'Build it manually'),
        Button({ variant: 'primary', 'data-key': 'fl-start-review-edit', onclick: () => { dlg.close(); focusKey('fl-start-describe'); } }, 'Change the description')),
    ] : [
      Paragraph({}, `The assistant drafted ${plural(count, 'step')} from your description${doc.systems?.length ? `, on ${doc.systems.map((s) => s.name).join(', ')}` : ''}. Check they’re right: the flow’s pages are drafted from them.`),
      notes ? Paragraph({ muted: true, 'data-key': 'fl-start-notes' }, `The assistant noted: ${notes}`) : null,
      warnings.length ? h('details', { 'data-key': 'fl-start-warnings' }, h('summary', {}, plural(warnings.length, 'warning')), h('ul', {}, warnings.slice(0, 20).map((w) => h('li', {}, w)))) : null,
      h('div', { class: 'stack', 'data-key': 'fl-start-steps' }, reviewSteps(context, dlg, doc)),
      h('div', { class: 'actions' },
        Button({ 'data-key': 'fl-start-review-edit', onclick: () => { dlg.close(); announce('Nothing was made. Change the description and send it again.'); focusKey('fl-start-describe'); } }, 'Change the description'),
        Button({
          variant: 'magic', 'data-key': 'fl-start-review-use',
          onclick: async () => {
            dlg.close();
            const whyNot = assistantWhyNot(context);
            if (await makeFlowFrom(context, { from: DESCRIBED, id: doc.id, doc }, { assistant: !whyNot, guidance: description })) reset();
          },
        }, '✦ Use these steps')),
    ]),
  });
}
