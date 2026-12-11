// The assistant's pane, in a flow's overview in Build, and Assistant's notes on the Procedures tab
// (docs/plans/procedures.md, *The assistant*). The conversation itself is lib/assistant/session.js;
// this is the person's side of it: the start, their messages, the assistant's questions (a page to open, which on
// a system's first page says where the system is; what the procedure leaves out), the previews, what the assistant
// changed with Undo, a way to check the flow, and what it has seen. Nothing of a
// conversation is kept: closing the pane, or the sidebar, ends it; only the assistant's notes last, and what it
// changed in the flow. Which flow a conversation was open on is kept for the browser session (storage.session,
// never on disk), so a sidebar opened again after one closed mid-conversation says so and offers to carry on: a
// new conversation that starts from the flow as it is now. Every word from the model or a procedure reaches the
// page as text, never HTML.
/* global browser */
import { h, plural, announce, describeError, quietly } from '../ui/dom.js';
import { tabList, tabPanel } from '../ui/tabs.js';
import { markdown } from '../ui/markdown.js';
import { confirmDialog } from '../ui/dialog.js';
import { allowed } from '../lib/access.js';
import { getPolicy } from '../lib/policy.js';
import { approveUnseen, previewBeforeSend } from '../lib/ai/boundary.js';
import { ASSISTANT_OFF_TEXT, aiReady, assistantAllowed, assistantConfig, assistantOffered, getSettings, saveSettings, toolCallingCheck } from '../lib/ai/settings.js';
import { DESCRIBED, coverage, flattenSteps, setSystemAddress, systemAddressFromTab } from '../lib/procedures.js';
import { changedFlowFor, pageLabelledValues, pageTextOf, setProcedureSystem, updateCase, updateFlow } from '../lib/core.js';
import { setManual } from '../lib/case.js';
import { validateFlow } from '../lib/flows.js';
import { modelReady, scanText } from '../lib/privacy-client.js';
import { createSession } from '../lib/assistant/session.js';
import { noteProblem, notesStore, otherNotes, writeNote } from '../lib/assistant/notes.js';
import { boundaryContext } from './privacy.js';
import { libraryFlows, makePageHere, openFlowAt, pageToMakeHere, templateForAssistant } from './flows.js';
import { Button, Info, Paragraph } from '../ui/components.js';
import { lookCard, lookHeading, lookPresenter, onLookMessage } from './look.js';

export const asUi = {
  flowId: null, // the flow the conversation is about
  session: null,
  starting: false,
  log: [], // [{ n, who: 'assistant' | 'you' | 'tool' | 'refused' | 'error', text }]
  message: '', // what the person is typing
  pending: null, // a question for the person: { kind: 'ask' | 'open' | 'look', …, resolve }
  approved: new Set(), // what has been let in from the tab, exactly, in this conversation: not asked about again (look.js)
  pagesIn: new Map(), // the pages let in from the tab, by address: their text and the person's choices (look.js)
  seenOpen: false,
  openRuns: new Set(), // the runs of the assistant's changes opened to read, by their first entry's n
  noteEdit: null, // the note being edited on the Procedures tab: { path, text }
  view: null, // the flow's tab: { flowId, tab: 'assistant' | 'manual' }, or null for the default
  interrupted: null, // a conversation that ended when the sidebar closed: { flowId }
  // Grounding a route with the open case, from the Case tab's ✦ Ground this route with this case
  // (docs/plans/per-case-grounding.md): { caseId, stepId, flowId, answers: [{ field, value }] }.
  grounding: null,
};
// The flow a conversation is open on, for the browser session: a sidebar that closes can't say it ended.
const OPEN_KEY = 'assistantOpen';
const markOpen = (flowId) => browser.storage.session?.set({ [OPEN_KEY]: { flowId } }).catch(() => {});
const unmarkOpen = () => browser.storage.session?.remove(OPEN_KEY).catch(() => {});
let n = 0;
let heard = 0; // the last log entry announced
// A log entry, said once through announce(): the entries since the last, together, once the current task is done
// (several can arrive at once, and a second announcement would cut off the first). What the person did themselves
// isn't said back to them, nor is a question once answered ({ quiet }: it was said as the question card).
const say = (who, text, { quiet = false, page = null } = {}) => {
  asUi.log.push({ n: ++n, who, text: String(text), quiet, page });
  if (n === heard + 1) queueMicrotask(sayNew);
  setTimeout(toLatest);
};
// The sidebar scrolls to the conversation's latest message, as a chat does: the conversation has no scroller of its
// own, so the sidebar is the one thing that scrolls. What follows the log (a question, else the message box) is
// brought into view, and the latest message with it, just above.
function toLatest() {
  const el = ['as-pending', 'as-working', 'as-compose', 'as-chat'].map((k) => document.querySelector(`[data-key="${k}"]`)).find(Boolean);
  el?.scrollIntoView?.({ block: 'nearest' });
}
function sayNew() {
  const fresh = asUi.log.filter((x) => x.n > heard && x.who !== 'you' && !x.quiet);
  heard = n;
  // Said to screen readers only: the conversation shows them, so a toast would only cover it.
  if (fresh.length) announce(fresh.map((x) => `${WHO[x.who]}: ${x.text}`).join('\n'), { toast: false });
}
// Focus on what to do next, once the pane is drawn (render() draws synchronously).
const focusKey = (key) => { const el = document.querySelector(`[data-key="${key}"]`); el?.focus(); return !!el; };
const isWeb = (url) => /^https?:/.test(url || '');

/** A message from a page showing what the assistant would read of it (look.js). */
export const onPreviewMessage = (msg, sender) => onLookMessage(msg, sender, () => current?.()?.act.render());

// Grounding a route with the case that is open: the assistant works while that case is open, on that flow.
const groundingHere = (context, flow = null) => !!asUi.grounding && context.data.case?.id === asUi.grounding.caseId && (!flow || flow.id === asUi.grounding.flowId);

/** Is the assistant offered here: the remote AI on, the organisation allowing it, tool calling not found missing, no case open but the one it grounds a route with? */
export const assistantHere = (context) => assistantOffered(context.data.settings, context.data.policy) && (!context.data.case || groundingHere(context));

/**
 * ✦ Ground this route with this case (the Case tab): the flow (the caseworker's own, or the copy made of a library
 * flow) opens in Build on the assistant's tab, which offers to start with the case's answers so far. Nothing is
 * sent until the person starts it.
 */
export function groundWith(g) {
  if (asUi.flowId && asUi.flowId !== g.flowId) closeAssistant();
  asUi.grounding = g;
  showTab(g.flowId, 'assistant');
}

/** Back to the case at the step it was grounded from, on the changed flow. */
async function backToCase(context) {
  const g = asUi.grounding;
  closeAssistant();
  asUi.grounding = null;
  const { data, act, ui } = current?.() || context;
  const changed = data.case ? changedFlowFor(data.case, data.flows || [], data.library?.sets?.[data.case.library?.commit]) : null;
  if (changed) await act.useChangedFlow(changed.id);
  if (g?.stepId) ui.view.step = g.stepId;
  await act.setMode('casework');
}

/** Why the assistant isn't offered here, or null when it is: { why, settings } (settings: it is fixed in Settings). */
export function assistantWhyNot({ data }) {
  if (!aiReady(data.settings, data.policy)) return { why: 'The ✦ Remote AI is off', settings: true };
  if (!assistantAllowed(data.policy)) return { why: ASSISTANT_OFF_TEXT };
  const check = toolCallingCheck(data.settings, data.policy);
  if (check?.ok === false) return { why: `Your model didn’t use tools when its connection was tested${check.why ? ` (${check.why.replace(/\.$/, '')})` : ''}`, settings: true };
  if (data.case && !groundingHere({ data })) return { why: 'A case is open: finish or discard it first' };
  return null;
}

/** Start the assistant on a flow just made from a procedure: the pane opens, and the start is sent (redacted as the settings say). */
export const startAssistant = (context, flow) => openAssistant(context, flow);

// The sidebar's context as it is now (sidebar.js sets it): data is loaded afresh on every storage change, so a
// conversation never works from the data it started with.
let current = null;
export function useContext(fn) { current = fn; }

// What the conversation needs from the browser and the person (session.js's host).
function hostFor(start, flowId) {
  const live = () => current?.() || start;
  const ask = (pending) => new Promise((resolve) => {
    asUi.pending = { ...pending, resolve: (v) => { asUi.pending = null; resolve(v); live().act.render(); focusKey('as-message'); } };
    // A question waits for the person, so it is shown, on the assistant's tab.
    showTab(flowId, 'assistant');
    live().act.render();
    void live().act.syncPage?.();
    focusKey('as-pending-title');
    setTimeout(toLatest);
  });
  return {
    config: () => assistantConfig(),
    policy: () => getPolicy(),
    async toolCalling() { return toolCallingCheck(await getSettings(), await getPolicy()); },
    async saveToolCalling(result, config) {
      await saveSettings({ toolCalling: { baseUrl: config.baseUrl, model: config.model, api: config.api, ok: result.ok, ...(result.ok ? {} : { why: result.why }), at: new Date().toISOString() } });
    },
    async flow() {
      const { flows = [] } = await browser.storage.local.get('flows');
      const f = flows.find((x) => x.id === flowId);
      if (!f) throw new Error('That flow is no longer on this computer');
      return f;
    },
    updateFlow: (fn) => updateFlow(flowId, fn),
    library: () => { const c = live(); return c.data.lib ? { lib: c.data.lib, flows: libraryFlows(c) } : null; },
    systems: () => live().data.procedureSystems || {},
    notes: notesStore(),
    scan: async (text) => (modelReady() ? scanText(text).catch(() => []) : []),
    modelReady: async () => modelReady(),
    // A note is shown before it is kept when it replaces one the assistant didn't write in this conversation, or
    // when the on-device model isn't ready (the patterns alone can miss a name).
    confirmNote: (path, text, { replaces = false } = {}) => confirmDialog({
      title: `Keep the assistant’s note ${path}?`,
      text: `${replaces ? 'It replaces the note kept there now, which the assistant didn’t write in this conversation.' : 'The on-device privacy model isn’t ready, so check it holds no one’s details.'}\n\n${text}`,
      confirm: 'Keep the note', cancel: 'Don’t keep it',
    }),
    // The open case's id: the conversation runs while it is the one it grounds a route with, never another.
    caseOpen: async () => (await browser.storage.local.get('case')).case?.id || false,
    // The case's answer at a decision, as the person gave it to the assistant: put into the case as typed.
    setCaseValue: async (key, value) => { const g = asUi.grounding; if (g?.caseId) await updateCase(g.caseId, (c) => { setManual(c, key, value); }); },
    // Only what comes from the browser (a page in the tab) is shown first; anything else is
    // redacted as the settings say and sent without asking, so a turn doesn't stop for its own procedure and notes.
    async preview(request, { tab, browser: fromBrowser = false, page } = {}) {
      // A page's values beside a label are treated as personal, as when a template is asked for while a flow is
      // authored; a title or body text is left to the detectors (the privacy model), and to the person.
      const values = (tab ? await pageLabelledValues(tab.id).catch(() => []) : []) || [];
      const extraKnown = [...new Set(values.map((v) => String(v).trim()).filter((v) => v.length > 2 && v.length <= 200))].map((text) => ({ category: 'reference', text }));
      const ctx = await boundaryContext({ ...live(), extraKnown }, request.parts);
      if (!fromBrowser) return approveUnseen(request, ctx);
      // A page read from the tab is shown on the page itself, with the pane's card to decide (look.js).
      return previewBeforeSend(request, ctx, tab && typeof page === 'string' ? { present: lookPresenter({ tab, page, ask, context: live, approved: asUi.approved, pages: asUi.pagesIn }) } : {});
    },
    tab: async () => { const { ui } = live(); return ui.page && isWeb(ui.page.url) ? { id: ui.page.id, url: ui.page.url, title: ui.page.title } : null; },
    pageText: (tab) => pageTextOf(tab.id),
    readAllowed: (url) => allowed(live().data.access, url, 'read').ok,
    askUser: ({ question, options, multiple, answerTo }) => ask({ kind: 'ask', question, options, multiple, answerTo }),
    askOpen: ({ request, page, system }) => ask({ kind: 'open', request, page, system }).then((v) => v || null),
    // Its request is shown on the page too, the values in it drawn by their words; one exactly like a request
    // already let in isn't asked about again.
    makeTemplate: (pageId) => templateForAssistant(live(), flowId, pageId, {
      presentFor: (page) => (typeof page === 'string' && isWeb(live().ui.page?.url)
        ? lookPresenter({ tab: { id: live().ui.page.id, url: live().ui.page.url }, page, ask, context: live, match: true, approved: asUi.approved, pages: asUi.pagesIn }) : null),
    }),
    // Each entry is said once, by say().
    onEvent: (e) => {
      if (e.type === 'message') say('assistant', e.plain || e.text);
      else if (e.type === 'change') say('tool', e.plain || e.said);
      else if (e.type === 'tool' && e.refused) say('couldnt', e.plain || e.said);
      else if (e.type === 'refused') say('refused', e.why);
      else if (e.type === 'failure') say('error', `${e.name} didn’t work: ${describeError(e.error)}`);
      else if (e.type === 'error') say('error', `The assistant stopped: ${e.error}`);
      if (e.type !== 'delta' && e.type !== 'call') live().act.render();
    },
  };
}

function endConversation() {
  asUi.pending?.resolve(null);
  asUi.session?.close();
  Object.assign(asUi, { flowId: null, session: null, starting: false, log: [], message: '', pending: null, seenOpen: false, openRuns: new Set(), view: null, interrupted: null, approved: new Set(), pagesIn: new Map() });
  heard = n;
}

/** End the conversation: nothing of it is kept. */
export function closeAssistant() {
  endConversation();
  void unmarkOpen();
}

/**
 * Sidebar start: a conversation that was open when the sidebar closed ended with it. Its flow opens again in
 * Build on the assistant's tab, which says so and offers to carry on. Nothing is sent until the person chooses to.
 */
export async function resumeAssistant(context) {
  const { [OPEN_KEY]: was } = await browser.storage.session.get(OPEN_KEY).catch(() => ({}));
  if (!was?.flowId || asUi.flowId) return;
  const flow = (context.data.flows || []).find((f) => f.id === was.flowId);
  if (!flow || !isObj(flow.procedure) || context.data.case) { void unmarkOpen(); return; }
  asUi.interrupted = { flowId: flow.id };
  showTab(flow.id, 'assistant');
  if (context.data.settings?.mode === 'build') {
    await openFlowAt(context, { flowId: flow.id });
    focusKey('as-resume');
  }
  announce(`The assistant’s conversation on ${flow.name} ended when the sidebar closed. What it changed in the flow is kept.`);
}

async function openAssistant(context, flow, { resumed = false } = {}) {
  endConversation();
  void markOpen(flow.id);
  Object.assign(asUi, { flowId: flow.id, starting: true });
  showTab(flow.id, 'assistant');
  context.act.render();
  void context.act.syncPage?.();
  focusKey('as-title');
  // A start that is cancelled or fails ends the conversation (session.js closes it): the pane goes, saying why,
  // and focus goes back to the button.
  const ended = (why, error) => {
    closeAssistant();
    (current?.() || context).act.render();
    focusKey('proc-assistant');
    announce(why, { error });
  };
  try {
    const [bundle, prompt] = await Promise.all([
      import('../vendor/aquarium.js'),
      fetch(browser.runtime.getURL('prompts/assistant.md')).then((r) => { if (!r.ok) throw new Error('Could not load the assistant’s instructions'); return r.text(); }),
    ]);
    if (asUi.flowId !== flow.id) return;
    const g = groundingHere(context, flow) ? asUi.grounding : null;
    const session = createSession({ bundle, host: hostFor(context, flow.id), flowId: flow.id, systemPrompt: prompt, resumed, route: g ? { caseId: g.caseId, answers: g.answers } : null });
    asUi.session = session;
    say('you', resumed ? 'Carried on with the assistant on this flow.' : 'Started the assistant on this flow.');
    const r = await quietly(() => session.start());
    if (asUi.session !== session) return;
    if (!session.started) { ended(r.why || 'The assistant didn’t start', !!r.noTools); return; }
    // The case's path, when it ends, says a route was grounded with it (lib/visualise.js).
    if (g?.caseId) await updateCase(g.caseId, (c) => { c.grounding = true; }).catch(() => {});
  } catch (e) {
    if (asUi.flowId === flow.id) ended(`The assistant couldn’t start: ${describeError(e)}`, true);
    return;
  } finally {
    asUi.starting = false;
  }
  (current?.() || context).act.render();
}

async function sendMessage(context) {
  const words = asUi.message.trim();
  if (!words || !asUi.session || asUi.session.busy) return;
  say('you', words);
  asUi.message = '';
  context.act.render();
  try {
    const r = await quietly(() => asUi.session.send(words));
    if (r.ok === false && r.why) { asUi.log.pop(); asUi.message = words; announce(r.why); }
  } catch (e) { say('error', describeError(e)); }
  context.act.render();
  focusKey('as-message');
}

async function undoLast(context) {
  try {
    const last = await asUi.session.undo();
    say('you', `Undid the assistant’s change: ${last.plain || last.said}`);
  } catch (e) { announce(describeError(e), { error: true }); }
  context.act.render();
  focusKey(asUi.session?.changes.length ? 'as-undo' : 'as-message');
}

// Where a system is, from the page in the tab as the person says its first page is open: as the panel's Systems
// keeps it, the site rules asked, kept on this computer. The conversation gives the flow's pages for that system the
// address (as its change, for Undo) and the assistant gets its shape. The address, or null when it can't be kept.
async function keepSystemHere(context, system) {
  let address;
  try { address = setSystemAddress({}, system.id, systemAddressFromTab(context.ui.page.url))[system.id]; } catch (e) { announce(describeError(e), { error: true }); return null; }
  if (!allowed(context.data.access, address, 'navigate').ok) { announce(`Power Loader doesn’t work on this site: the site rules block it, so ${system.name} can’t be there`, { error: true }); return null; }
  try {
    await setProcedureSystem(system.id, address);
    context.data.procedureSystems = setSystemAddress(context.data.procedureSystems || {}, system.id, address);
    return address;
  } catch (e) { announce(describeError(e), { error: true }); return null; }
}

// A question's words, as its card asks it.
const asked = (p) => (p.kind === 'open' ? p.request : p.question);
// A question answered goes into the conversation as the assistant's, then the person's answer (both said already).
function answered(p, answer) {
  say('assistant', asked(p), { quiet: true });
  say('you', answer);
}

// A page as the person knows it: drafted from a procedure step and not renamed, the step's own words, whole (its
// name was cut from them); otherwise its name.
function pageWords(context, page) {
  const flow = (context.data.flows || []).find((f) => f.id === asUi.flowId);
  const doc = flow?.procedure?.doc;
  const id = Array.isArray(page.procedure) ? page.procedure[0] : null;
  const step = doc && id ? flattenSteps(doc).find((x) => x.step.id === id)?.step : null;
  const name = String(page.name || '').replace(/…$/, '').trim();
  return step && name && String(step.text).replace(/\s+/g, ' ').trim().startsWith(name) ? step.text : page.name;
}

// The tab, for a question that needs it: only that it isn't a web page (its title is in Firefox's own title bar).
const tabLine = (context, here) => (here ? null : h('span', { class: 'muted' }, 'This tab isn’t showing a web page.'));

// The names of the systems the flow's procedure works in, longest first, so one inside another isn't split.
function systemNames(context, extra) {
  const flow = (context.data.flows || []).find((f) => f.id === asUi.flowId);
  const systems = Array.isArray(flow?.procedure?.doc?.systems) ? flow.procedure.doc.systems : [];
  const names = [...systems.map((x) => x?.name), extra].filter((x) => typeof x === 'string' && x.trim().length > 1);
  return [...new Set(names)].sort((a, b) => b.length - a.length);
}

/** The assistant's words with each system's name in bold, so where to go stands out. Text only, never HTML. */
export function boldSystems(text, names) {
  let parts = [String(text ?? '')];
  for (const name of names) {
    parts = parts.flatMap((part) => {
      if (typeof part !== 'string') return [part];
      const bits = part.split(name);
      return bits.flatMap((b, i) => (i ? [h('b', {}, name), b] : [b])).filter((x) => x !== '');
    });
  }
  return parts;
}

function pendingCard(context) {
  const p = asUi.pending;
  if (!p) return null;
  const title = h('h4', { 'data-key': 'as-pending-title', id: 'as-pending-title', tabindex: '-1' }, p.kind === 'look' ? lookHeading(p.look) : p.kind === 'open' ? 'Open a page in your tab' : 'The assistant asks');
  const skip = (label) => Button({ variant: 'link', size: 's', 'data-key': 'as-pending-skip', onclick: () => { answered(p, 'Didn’t answer.'); p.resolve(null); } }, label);
  const here = context.ui.page && isWeb(context.ui.page.url);
  const card = (...children) => h('div', { class: 'as-ask stack', role: 'group', 'aria-labelledby': 'as-pending-title', 'data-key': 'as-pending' }, ...children);
  if (p.kind === 'look') return lookCard(context, p, { card, title, said: (text) => say('you', text) });
  if (p.kind === 'open') {
    // A page not made yet is made from the tab by the person's own "It's open", as Use the current page does.
    const make = here ? pageToMakeHere(context, asUi.flowId, p.page) : null;
    const open = async () => {
      // The system's first page: where it is, from this tab, before the page is made from it.
      const address = p.system ? await keepSystemHere(context, p.system) : null;
      if (p.system && !address) return;
      if (make && !await makePageHere(context, asUi.flowId, make.id)) return;
      answered(p, `${make ? `It’s open: ${context.ui.page.title || 'the page in my tab'}. Use it for “${make.name}”${/[.!?]$/.test(make.name) ? '' : '.'}` : `It’s open: ${context.ui.page.title || 'the page in my tab'}.`}${address ? ` ${p.system.name} is at ${address}.` : ''}`);
      p.resolve(address ? { address } : true);
    };
    return card(
      title,
      Paragraph({ class: 'as-ask-text' }, boldSystems(p.request, systemNames(context, p.system?.name))),
      // The step the page is for, in the procedure's own words, whole: never on the button.
      make ? Paragraph({ muted: true, 'data-key': 'as-open-for' }, 'For the step: ', h('span', { style: 'white-space:pre-wrap' }, pageWords(context, make))) : null,
      tabLine(context, here),
      h('div', { class: 'row' },
        Button({ variant: 'magic', size: 's', 'data-key': 'as-open-done', disabled: !here, onclick: open }, make ? 'It’s open: use this tab' : 'It’s open'),
        skip('Skip'),
        // A system's first page: where the system is comes from this tab, and is kept on this computer.
        p.system ? Info({ label: `About where ${p.system.name} is`, 'data-key': 'as-open-system' }, `Power Loader keeps where ${p.system.name} is on this computer, from this tab’s address. The assistant only sees its shape.`) : null));
  }
  if (p.answerTo) {
    // An email's recipient: typed, kept on this computer, and the assistant is told only that it was set.
    const send = () => { const v = document.getElementById('as-answer')?.value.trim(); if (!v) { announce('Type the address, or choose not to answer', { error: true }); return; } answered(p, 'Answered (kept on this computer).'); p.resolve({ answer: v }); };
    return card(
      title,
      Paragraph({ class: 'as-ask-text' }, boldSystems(p.question, systemNames(context))),
      h('label', { for: 'as-answer' }, 'Email address', h('span', { class: 'hint' }, ' · stays on this computer')),
      h('input', { type: 'email', id: 'as-answer', 'data-key': 'as-answer', multiple: true, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } } }),
      h('div', { class: 'row' }, Button({ variant: 'primary', size: 's', 'data-key': 'as-answer-send', onclick: send }, 'Answer'), skip('Don’t answer')));
  }
  return card(title, choices(context, p), h('div', { class: 'row' },
    Button({ variant: 'primary', size: 's', 'data-key': 'as-answer-send', onclick: () => sendChoice(p) }, 'Answer'),
    skip('Don’t answer')));
}

// The assistant's question as GOV.UK radios (one answer) or checkboxes (multiple), the last choice always
// "Something else", which opens a box under it for the person's own words. With no options, just the box.
const OTHER = 'Something else';
function choices(context, p) {
  p.chosen ||= [];
  const options = p.options || [];
  const type = p.multiple ? 'checkbox' : 'radio';
  const pick = (i, on) => {
    if (!p.multiple) { p.chosen = i === 'other' ? [] : [options[i]]; p.other = i === 'other'; } else if (i === 'other') p.other = on;
    else p.chosen = on ? [...new Set([...p.chosen, options[i]])] : p.chosen.filter((o) => o !== options[i]);
    context.act.render();
    if (i === 'other' && p.other) setTimeout(() => focusKey('as-other'));
  };
  const box = () => h('textarea', {
    id: 'as-other', 'data-key': 'as-other', rows: 2, class: 'as-grow', value: p.otherText || '',
    oninput: (e) => { p.otherText = e.target.value; grow(e.target); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendChoice(p); } },
  });
  if (!options.length) {
    p.other = true;
    return [Paragraph({ class: 'as-ask-text', id: 'as-question' }, boldSystems(p.question, systemNames(context))), h('label', { class: 'sr', for: 'as-other' }, 'Your answer'), box()];
  }
  const item = (i, label) => {
    const id = `as-option-${i}`;
    const on = i === 'other' ? !!p.other : p.chosen.includes(options[i]);
    return h('div', { class: 'pl-choice' },
      h('input', { type, id, name: 'as-choice', 'data-key': id, checked: on, 'aria-controls': i === 'other' ? 'as-reveal' : undefined, 'aria-expanded': i === 'other' ? String(on) : undefined, onchange: (e) => pick(i, e.target.checked) }),
      h('label', { for: id }, label));
  };
  return h('fieldset', { class: 'pl-choices', 'aria-describedby': p.multiple ? 'as-choice-hint' : undefined },
    h('legend', { class: 'as-ask-text' }, boldSystems(p.question, systemNames(context))),
    p.multiple ? h('span', { class: 'muted', id: 'as-choice-hint' }, 'Select all that apply.') : null,
    options.map((o, i) => item(i, o)),
    item('other', OTHER),
    p.other ? h('div', { class: 'pl-reveal', id: 'as-reveal' }, h('label', { for: 'as-other' }, 'Your answer'), box()) : null);
}
// A box that grows with its words, so a long answer wraps in view rather than scrolling inside it.
function grow(el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; }

function sendChoice(p) {
  const own = p.other ? String(p.otherText || '').trim() : '';
  if (p.other && !own) { announce(p.options?.length ? 'Type your answer under Something else, or choose another answer' : 'Type an answer, or choose not to answer', { error: true }); focusKey('as-other'); return; }
  const chosen = p.chosen || [];
  if (!chosen.length && !own) { announce('Choose an answer, or choose not to answer', { error: true }); focusKey('as-option-0'); return; }
  answered(p, [...chosen, own].filter(Boolean).join('; '));
  p.resolve({ chosen, answer: own });
}

// One entry of the conversation: the person's and the assistant's words as speech bubbles, the assistant's changes
// as lines between them, and what went wrong as a notice. The speaker is said, and shown where there's no bubble.
function bubble(x, context) {
  const kind = x.who === 'you' ? 'as-you' : x.who === 'assistant' ? 'as-them' : x.who === 'refused' || x.who === 'error' ? 'as-bad notice bad' : 'as-event';
  const label = x.who === 'you' || x.who === 'assistant' || x.who === 'tool';
  return h('li', { class: kind, 'data-key': `as-log-${x.n}` },
    x.who === 'tool' ? h('span', { 'aria-hidden': 'true' }, '✓ ') : null,
    h(label ? 'span' : 'b', { class: label ? 'sr' : undefined }, `${WHO[x.who]}: `),
    // The assistant's words as Markdown, drawn as text nodes (ui/markdown.js): never HTML.
    x.who === 'assistant' ? h('div', { class: 'as-md' }, markdown(x.text)) : h('span', { class: 'as-text' }, x.text));
}

// When the assistant's turn has ended: a way to the flow builder, at the first page its checks name, to check the
// flow. The page's name is said beside the button, never on it.
function checkFlow(context, flow) {
  const first = validateFlow(flow).find((i) => i.pageId && flow.pages.some((p) => p.id === i.pageId));
  const page = first ? flow.pages.find((p) => p.id === first.pageId) : null;
  const go = async () => {
    showTab(flow.id, 'manual');
    if (page) await openFlowAt(context, { flowId: flow.id, pageId: page.id });
    else context.act.render();
    void context.act.syncPage?.();
    focusKey('fv-tab-manual');
  };
  return h('div', { class: 'stack', style: 'gap:4px', 'data-key': 'as-check-flow' },
    Button({ size: 's', 'data-key': 'as-check', style: 'align-self:flex-start', onclick: go }, 'Check the flow'),
    Paragraph({ muted: true }, page ? h('span', {}, 'In the flow builder, at the first page its checks name: ', h('b', { style: 'white-space:pre-wrap' }, pageWords(context, page))) : 'In the flow builder: its checks list no problem.'));
}

const stopButton = (s) => Button({ icon: 'stop', size: 's', 'data-key': 'as-stop', onclick: () => { asUi.pending?.resolve(null); s.stop(); announce('Stopped'); } }, 'Stop');

// The conversation's entries, with each run of the assistant's changes folded into one line ("✓ 6 changes"), opened
// to read them. While the assistant is still on a run, its latest change shows under the fold, so something is
// plainly happening without the list growing down the page.
function logEntries(context, busy) {
  const items = [];
  let run = null;
  for (const x of asUi.log) {
    if (x.who !== 'tool') { run = null; items.push(x); continue; }
    if (!run) items.push(run = { run: true, n: x.n, entries: [] });
    run.entries.push(x);
  }
  return items.map((x, i) => {
    if (!x.run) return bubble(x, context);
    if (x.entries.length === 1) return bubble(x.entries[0], context);
    const live = busy && i === items.length - 1;
    return h('li', { class: 'as-run', 'data-key': `as-log-${x.n}` },
      h('details', { open: asUi.openRuns.has(x.n), ontoggle: (e) => { if (e.target.open) asUi.openRuns.add(x.n); else asUi.openRuns.delete(x.n); } },
        h('summary', {}, h('span', { 'aria-hidden': 'true' }, '✓ '), plural(x.entries.length, 'change')),
        h('ol', { class: 'plain' }, x.entries.map((e) => h('li', { 'data-key': `as-log-${e.n}` }, h('span', { class: 'sr' }, `${WHO.tool}: `), e.text)))),
      live ? Paragraph({ muted: true, class: 'as-run-latest', 'aria-hidden': 'true' }, x.entries.at(-1).text) : null);
  });
}

const WHO = { assistant: 'Assistant', you: 'You', tool: 'Assistant’s change', couldnt: 'The assistant couldn’t', refused: 'Refused', error: 'Problem' };

// How long the conversation is, as the AI measured it, as a ring filling towards the limit at which old page reads are
// trimmed (Settings' assistantContextTokens), beside Close. Its words are its label and tooltip.
const tokens = (n) => (n >= 10000 ? Math.round(n / 1000) * 1000 : n).toLocaleString('en-GB');
const RING = 2 * Math.PI * 13;
export function sizeRing(u) {
  if (!u?.requests || !u.limit) return null;
  const pct = Math.min(100, Math.round((u.context / u.limit) * 100));
  const said = `This conversation is about ${tokens(u.context)} tokens long, ${pct}% of ${tokens(u.limit)}.${u.trimming ? ` It passed ${tokens(u.limit)}, so older page reads are trimmed${u.trimmed ? ` (${plural(u.trimmed, 'read')} now)` : ''}: the assistant reads a page again if it needs it.` : ''}`;
  return h('span', { class: `as-size${u.trimming ? ' over' : pct >= 80 ? ' near' : ''}`, 'data-key': 'as-size', role: 'img', 'aria-label': said, title: said },
    h('svg', { viewBox: '0 0 32 32', 'aria-hidden': 'true', focusable: 'false' },
      h('circle', { class: 'as-size-track', cx: 16, cy: 16, r: 13 }),
      h('circle', { class: 'as-size-fill', cx: 16, cy: 16, r: 13, 'stroke-dasharray': `${(RING * pct) / 100} ${RING}`, transform: 'rotate(-90 16 16)' })),
    h('span', { class: 'as-size-n', 'aria-hidden': 'true' }, `${pct}%`));
}

function seenList() {
  const entries = asUi.session?.ledger.entries || [];
  return h('details', { 'data-key': 'as-seen', open: asUi.seenOpen, ontoggle: (e) => { asUi.seenOpen = e.target.open; } },
    h('summary', {}, `What the assistant has seen · ${entries.length}`),
    Paragraph({ muted: true }, 'Everything sent to the AI is built from these, and each request is checked against them before it leaves.'),
    entries.length ? h('ol', { class: 'plain stack', style: 'gap:6px' }, entries.map((x) => h('li', { class: 'stack', style: 'gap:2px' },
      h('span', {}, h('b', {}, x.label), ` · ${{ start: 'the start', look: 'a page you let in', message: 'your message', answer: 'your answer', file: 'a file it read', tool: 'its tool’s result' }[x.source] || x.source}`),
      h('pre', { style: 'white-space:pre-wrap;max-height:160px;overflow:auto;margin:0', tabindex: '0', 'aria-label': `${x.label}, as sent` }, x.text.length > 4000 ? `${x.text.slice(0, 4000)}…` : x.text)))) : Paragraph({ muted: true }, 'Nothing yet.'));
}

/** A case opened (here or elsewhere): the assistant does nothing while one runs, so it is closed. */
export function caseOpened() {
  if (!asUi.flowId || asUi.grounding) return;
  closeAssistant();
  announce('The assistant was closed: it does nothing while a case is open');
}

/**
 * The pane, while the assistant is open for this flow: in the flow's overview and above a page's editor, so the
 * conversation, Stop, Undo and the assistant's questions stay in view when one of its tools opens a page.
 */
export function assistantPane(context, flow) {
  if (asUi.flowId !== flow.id) return null;
  if (context.data.case && !groundingHere(context, flow)) { closeAssistant(); announce('The assistant was closed: it does nothing while a case is open'); return null; }
  const s = asUi.session;
  const busy = asUi.starting || !!s?.busy;
  const undoWhy = s?.changes.length ? s.undoBlocked(flow) : null;
  return h('section', { class: 'card stack', 'aria-labelledby': 'as-title', 'data-key': 'as-pane' },
    h('div', { class: 'row between' },
      // The tab above already says ✦ Assistant: the heading is for screen readers and for focus.
      h('h3', { id: 'as-title', 'data-key': 'as-title', tabindex: '-1', class: 'sr' }, '✦ Assistant'),
      Button({ icon: 'close', 'aria-label': 'Close the assistant', variant: 'link', size: 's', 'data-key': 'as-close', onclick: () => { closeAssistant(); announce('The assistant is closed. Nothing of the conversation is kept; its notes are.'); context.act.render(); focusKey('proc-assistant') || focusKey('fl-back') || focusKey('fv-tab-manual'); } }, 'Close'),
      s?.started ? sizeRing(s.usage) : null),
    groundingHere(context, flow) ? groundingLine(context, flow) : Paragraph({ muted: true, 'data-key': 'as-about' }, `Work with the assistant to build a flow from ${fromWhat(flow)}. This conversation is lost when the sidebar closes.`),
    h('h4', { id: 'as-log-title', class: 'sr' }, 'Conversation with the assistant'),
    h('div', { class: 'as-chat', 'data-key': 'as-chat' },
      h('ol', { class: 'plain as-log', 'aria-labelledby': 'as-log-title', 'data-key': 'as-log' }, logEntries(context, busy)),
      // While it works there is nothing to type: the message box gives way to what it is doing, and Stop.
      busy && !asUi.pending ? h('div', { class: 'as-working', 'data-key': 'as-working' },
        Paragraph({ role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), asUi.starting ? ' Starting…' : ' Working…'),
        s ? stopButton(s) : null) : null),
    pendingCard(context),
    s?.started && !busy && !asUi.pending && asUi.log.length > 1 ? checkFlow(context, flow) : null,
    s?.started ? [
      busy ? null : [
        h('label', { class: 'sr', for: 'as-message' }, 'Message to the assistant'),
        h('div', { class: 'as-compose', 'data-key': 'as-compose' },
          h('textarea', { rows: 2, id: 'as-message', 'data-key': 'as-message', placeholder: 'Message the assistant', 'aria-describedby': 'as-message-hint', value: asUi.message, oninput: (e) => { asUi.message = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(context); } } }),
          Button({ variant: 'magic', size: 's', 'data-key': 'as-send', onclick: () => sendMessage(context) }, '✦ Send')),
        h('span', { class: 'sr', id: 'as-message-hint' }, 'Enter sends; Shift+Enter is a new line. Personal details found are replaced by placeholders before it is sent.'),
      ],
      // A question waiting: Stop is still there, under it.
      busy && asUi.pending ? h('div', { class: 'row' }, stopButton(s)) : null,
      !busy && s.changes.length ? h('div', { class: 'row' },
        // Why it can't be undone, on the button's tooltip only: not a line under the conversation.
        Button({ icon: 'undo', size: 's', 'data-key': 'as-undo', disabled: !!undoWhy, title: undoWhy ? `Undo isn’t available: ${undoWhy}.` : undefined, onclick: () => undoLast(context) }, 'Undo last change')) : null,
      s.changes.length ? Paragraph({ muted: true }, `It has made ${plural(s.changes.length, 'change')} in this conversation.`) : null,
      seenList(),
    ] : null);
}

// ------------------------------------------------------------------ the flow's two tabs

const showTab = (flowId, tab) => { asUi.view = { flowId, tab }; };
// Whether the flow is built with the assistant's tab beside the manual one: a flow drafted from a procedure, while
// the assistant is offered, or while it is open on it, or a route is to be grounded on it with the open case.
const tabbed = (context, flow) => asUi.flowId === flow.id || asUi.interrupted?.flowId === flow.id || groundingHere(context, flow) || (assistantHere(context) && isObj(flow.procedure));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// A flow drafted from steps the ✦ request wrote from the person's description, not from a written procedure.
const described = (flow) => flow.procedure?.from === DESCRIBED;
const fromWhat = (flow) => (described(flow) ? 'the steps from your description' : `the ${flow.procedure?.name || flow.procedure?.id || ''} procedure`);

// What is left to do on a flow from a procedure, in words, as its checks say: its pages not made and tested yet, and
// the procedure's steps not in it. null when there's nothing.
const NOT_MADE = new Set(['unbound', 'guide-unbound', 'empty', 'untested', 'changed']);
function stillToDo(flow) {
  const pages = new Set(validateFlow(flow).filter((i) => NOT_MADE.has(i.code) && i.pageId).map((i) => i.pageId)).size;
  const missing = isObj(flow.procedure?.doc) ? coverage(flow, flow.procedure.doc).missing : 0;
  const said = [
    pages ? `${plural(pages, 'page')} of ${flow.pages.length} ${pages === 1 ? 'isn’t' : 'aren’t'} made and tested yet` : null,
    missing ? `${plural(missing, 'step')} of the procedure ${missing === 1 ? 'isn’t' : 'aren’t'} in the flow yet` : null,
  ].filter(Boolean).join(', and ');
  return said ? `${said}.` : null;
}

/**
 * A flow's view in Build, given its manual editor (the overview, a page's or a timeline's editor), as tabs: ✦ Assistant
 * where the assistant can ground the flow (chosen while a conversation is open), the Flow builder (chosen otherwise),
 * and Visualise, the flow as a graph. manual() and visual() draw only on their own tab. above: what goes over the
 * tabs (the way back to all flows).
 */
export function flowTabs(context, flow, manual, above = null, visual = null) {
  const withAssistant = tabbed(context, flow);
  const open = asUi.flowId === flow.id;
  let selected = asUi.view?.flowId === flow.id ? asUi.view.tab : open && withAssistant ? 'assistant' : 'manual';
  if ((selected === 'assistant' && !withAssistant) || (selected === 'visualise' && !visual)) selected = 'manual';
  const tabs = [
    withAssistant ? { key: 'assistant', label: '✦ Assistant', badge: selected === 'assistant' ? null : asUi.pending ? 'asks you' : open && asUi.session?.busy ? 'working' : null } : null,
    { key: 'manual', label: 'Flow builder' },
    visual ? { key: 'visualise', label: 'Visualise' } : null,
  ].filter(Boolean);
  if (tabs.length < 2) return null;
  return [
    above,
    tabList({
      id: 'fv', label: 'How you build this flow', selected, className: 'tabs fv-tabs', tabs,
      onSelect: (tab) => { showTab(flow.id, tab); context.act.render(); void context.act.syncPage?.(); },
    }),
    tabPanel('fv', selected, h('div', { class: 'stack' }, selected === 'assistant' ? assistantTab(context, flow) : selected === 'visualise' ? visual() : manual())),
  ];
}

/** Show one of a flow's tabs in Build: 'assistant', 'manual' or 'visualise'. */
export const showFlowTab = (flowId, tab) => showTab(flowId, tab);

/**
 * Is the flow's ✦ Assistant tab, or its Visualise tab, the one showing? The page's outlines and pick mode are the flow
 * builder's: while another tab shows, they are taken off the page, so what the assistant read or tested isn't left marked.
 */
export function assistantTabShown(context, flow) {
  if (!flow) return false;
  const selected = asUi.view?.flowId === flow.id ? asUi.view.tab : asUi.flowId === flow.id ? 'assistant' : 'manual';
  return selected === 'visualise' || (selected === 'assistant' && tabbed(context, flow));
}

// Grounding with the open case: the case's answers so far, in the procedure's words, and the way back to it.
function groundingLine(context, flow) {
  const g = asUi.grounding;
  const answered = g.answers.map((a) => [flow.fields[a.field]?.label || a.field, a.value]);
  return h('div', { class: 'stack', style: 'gap:4px', 'data-key': 'as-grounding' },
    Paragraph({ muted: true }, answered.length ? 'This case so far:' : 'This case hasn’t met a decision yet.'),
    answered.length ? h('ul', { class: 'plain stack', style: 'gap:2px', 'data-key': 'as-grounding-answers' }, answered.map(([q, v]) => h('li', {}, `${q} `, h('b', {}, v)))) : null,
    Button({ variant: 'link', size: 's', 'data-key': 'as-back-to-case', style: 'align-self:flex-start', onclick: () => backToCase(context) }, '← Back to the case'));
}

// The assistant's tab: the conversation while it is open, otherwise what it does and how to start it.
function assistantTab(context, flow) {
  if (asUi.flowId === flow.id) return assistantPane(context, flow);
  const why = assistantWhyNot(context);
  if (groundingHere(context, flow)) {
    return h('section', { class: 'card stack', 'aria-labelledby': 'as-intro-title', 'data-key': 'as-intro' },
      h('h3', { id: 'as-intro-title', style: 'margin:0' }, '✦ Ground this route with this case'),
      groundingLine(context, flow),
      Paragraph({}, 'It grounds the pages on this route, and asks you which way the case goes at each decision. ',
        Info({ label: 'About grounding with a case' }, 'Pages grounded for earlier routes stay as they are. You see what it starts from before anything is sent: the procedure, this draft, the case’s answers and its notes on these systems. The case’s values are never sent.')),
      why ? Paragraph({ muted: true, 'data-key': 'as-intro-why' }, `${why.why}.`) : Button({ variant: 'magic', 'data-key': 'as-start', style: 'align-self:flex-start', onclick: () => openAssistant(context, flow) }, '✦ Start the assistant'));
  }
  if (asUi.interrupted?.flowId === flow.id) return interruptedCard(context, flow, why);
  return h('section', { class: 'card stack', 'aria-labelledby': 'as-intro-title', 'data-key': 'as-intro' },
    h('h3', { id: 'as-intro-title', style: 'margin:0' }, '✦ Build it with the assistant'),
    Paragraph({}, `The assistant works through ${described(flow) ? 'the steps from your description' : 'the procedure'} with you, a step at a time: it asks where each system is and which page to open, finds the label that holds each value, and asks about what ${described(flow) ? 'they leave' : 'the procedure leaves'} out. You see everything before it does; it never clicks or types on a page.`),
    stillToDo(flow) ? Paragraph({ 'data-key': 'as-intro-todo' }, stillToDo(flow)) : null,
    why ? Paragraph({ muted: true, 'data-key': 'as-intro-why' }, `${why.why}.`) : Button({ variant: 'magic', 'data-key': 'as-start', style: 'align-self:flex-start', onclick: () => openAssistant(context, flow) }, '✦ Start the assistant'),
    h('span', { class: 'muted' }, `You see what it starts from before anything is sent: ${described(flow) ? 'the steps' : 'the procedure'}, this draft and its notes on these systems. To build the flow yourself, use the Flow builder.`));
}

// A conversation that ended when the sidebar closed: what is kept and what isn't, and a way to carry on.
function interruptedCard(context, flow, why) {
  const notNow = () => { closeAssistant(); announce('The assistant isn’t carried on. Start it again from this tab whenever you like.'); context.act.render(); focusKey('as-start') || focusKey('fv-tab-manual'); };
  return h('section', { class: 'card stack', 'aria-labelledby': 'as-resume-title', 'data-key': 'as-interrupted' },
    h('h3', { id: 'as-resume-title', style: 'margin:0' }, '✦ The conversation ended when the sidebar closed'),
    Paragraph({}, 'What the assistant changed in the flow is kept. The conversation isn’t, nor Undo for its changes: closing the sidebar ends them, and nothing of them is stored.'),
    stillToDo(flow) ? Paragraph({ 'data-key': 'as-resume-todo' }, stillToDo(flow)) : null,
    why ? Paragraph({ muted: true, 'data-key': 'as-intro-why' }, `${why.why}.`) : null,
    h('div', { class: 'row' },
      why ? null : Button({ variant: 'magic', 'data-key': 'as-resume', onclick: () => openAssistant(context, flow, { resumed: true }) }, '✦ Carry on with the assistant'),
      Button({ variant: 'link', size: 's', 'data-key': 'as-resume-not-now', onclick: notNow }, 'Not now')),
    why ? null : h('span', { class: 'muted' }, 'A new conversation starts from the flow as it is now. You see what it starts from before anything is sent.'));
}

/** In the procedure panel: ✦ Ground it with the assistant, where it is offered. */
export function assistantButton(context, flow) {
  if (!assistantHere(context) || asUi.flowId === flow.id || asUi.interrupted?.flowId === flow.id) return null;
  return h('div', { class: 'stack', style: 'gap:4px' },
    Button({ variant: 'magic', size: 's', 'data-key': 'proc-assistant', style: 'align-self:flex-start', onclick: () => openAssistant(context, flow) }, '✦ Ground it with the assistant'),
    h('span', { class: 'muted' }, 'You see what it starts from before anything is sent: the procedure, this draft and its notes on these systems.'));
}

// ------------------------------------------------------------------ Assistant's notes, on the Procedures tab

async function saveNote(context, path, text) {
  const problem = await noteProblem(path, text, { scan: async (t) => (modelReady() ? scanText(t).catch(() => []) : []), count: otherNotes(context.data.assistantNotes, path) });
  if (problem) { announce(problem, { error: true }); return; }
  try { await writeNote(path, text); asUi.noteEdit = null; announce('Note saved'); } catch (e) { announce(describeError(e), { error: true }); return; }
  context.act.render();
  focusKey(`as-note-edit-${path}`);
}

/** Assistant's notes: what it keeps on this computer, one file a system, to read, edit and delete. */
export function assistantNotes(context) {
  const notes = context.data.assistantNotes && typeof context.data.assistantNotes === 'object' ? context.data.assistantNotes : {};
  const paths = Object.keys(notes).sort();
  return h('section', { class: 'card stack', 'aria-labelledby': 'as-notes-title', 'data-key': 'as-notes' },
    h('h3', { id: 'as-notes-title', style: 'margin:0' }, `Assistant’s notes · ${paths.length}`),
    Paragraph({ muted: true }, 'What the assistant learned about your systems, for next time.'),
    paths.length ? h('ul', { class: 'plain stack', style: 'gap:8px' }, paths.map((path) => {
      const editing = asUi.noteEdit?.path === path;
      return h('li', { class: 'stack', style: 'gap:4px', 'data-key': `as-note-${path}` },
        h('code', {}, path),
        editing ? [
          h('label', { class: 'sr', for: 'as-note-text' }, `Note ${path}`),
          h('textarea', { id: 'as-note-text', 'data-key': 'as-note-text', rows: 8, value: asUi.noteEdit.text, oninput: (e) => { asUi.noteEdit.text = e.target.value; } }),
          h('div', { class: 'row' },
            Button({ variant: 'primary', size: 's', 'data-key': 'as-note-save', onclick: () => saveNote(context, path, asUi.noteEdit.text) }, 'Save'),
            Button({ variant: 'link', size: 's', 'data-key': 'as-note-cancel', onclick: () => { asUi.noteEdit = null; context.act.render(); focusKey(`as-note-edit-${path}`); } }, 'Cancel')),
        ] : [
          h('pre', { style: 'white-space:pre-wrap;margin:0' }, notes[path]),
          h('div', { class: 'row' },
            Button({ icon: 'edit', variant: 'link', size: 's', 'data-key': `as-note-edit-${path}`, onclick: () => { asUi.noteEdit = { path, text: notes[path] }; context.act.render(); focusKey('as-note-text'); } }, 'Edit'),
            Button({
              variant: 'link-warning', size: 's', 'data-key': `as-note-delete-${path}`,
              onclick: async () => {
                if (!await confirmDialog({ title: `Delete ${path}?`, text: 'The assistant won’t have it next time.', confirm: 'Delete note', danger: true })) return;
                try { await writeNote(path, null); announce('Note deleted'); } catch (e) { announce(describeError(e), { error: true }); }
                context.act.render();
                focusKey('as-notes-title');
              },
            }, 'Delete')),
        ]);
    })) : Paragraph({ muted: true }, 'None yet. The assistant writes them as it grounds a procedure with you.'));
}

