// The assistant (docs/plans/procedures.md, *The assistant*): one conversation about one flow, on
// the aquarium harness, run in the sidebar's Build view only while the person has it open. This module is the
// configuration: the model and its transport (the assistant's fetch, never the global one), the tools, the
// filesystem, the ledger and the check on every request. Everything that needs the person or the browser comes
// through `host` (sidebar/assistant.js; a scripted one in the tests), so the whole conversation runs in Node with
// the real bundle and a fake gateway.
import { approve, prepare } from '../ai/boundary.js';
import { checkToolCalling } from '../ai/client.js';
import { assistantAllowed, ASSISTANT_OFF_TEXT } from '../ai/settings.js';
import { checkAllowed } from '../policy.js';
import { effectiveSettings } from '../privacy-detect.js';
import { isAddress } from '../journey.js';
import { escapeRe } from '../pii.js';
import { leaksIn } from '../drafts.js';
import { ROLES, keysOf, pageOf, renamePage, testCurrent, validateFlow } from '../flows.js';
import { canonical } from '../hash.js';
import { CHARS_PER_TOKEN, donePages, meteredFetch, trimReads } from './context.js';
import { addressFromSystem, confirmVisits, flattenSteps, groupOf, useSystemAddress } from '../procedures.js';
import { createLedger, checkRequest, placeholdersIn, Refused } from './ledger.js';
import { LEVEL_WORD, addressShape, procedureText, libraryFiles } from './view.js';
import { INDEX, changesOf, flowFiles, flowIndex, flowPathOf, pagePath, pageValues, routeMark, twinOf } from './flowfiles.js';
import { closedBackend, filesBackend, norm, notesBackend } from './fs.js';
import { noteProblem, otherNotes, systemNotePath } from './notes.js';
import { OPERATIONS, Refusal, systemOf, tag } from './tools.js';

export { Refusal };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const FILE_TOOLS = ['read_file', 'write_file', 'edit_file', 'ls', 'glob', 'grep'];
const WRITES = ['write_file', 'edit_file'];
// Calls that change the flow or the person's tab: run one at a time, in the order they were made, so a template is
// made before the tab moves to the next page asked for in the same turn.
const IN_ORDER = [...WRITES, 'open_page', 'make_template', 'ask_user'];
// Work that may outlast Stop (the person's answer, a page's test): given up on when the turn is stopped.
function untilStopped(work, signal) {
  if (!signal) return work;
  if (signal.aborted) { Promise.resolve(work).catch(() => {}); return Promise.reject(signal.reason); }
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
const within = (dir, p) => p === dir || p.startsWith(`${dir}/`);
const BUILTINS = { js: false, task: false, todos: false, files: true };
// What a flow is, compared for Undo: without when it was last saved.
const flowState = (f) => { const { updated, ...rest } = f; return JSON.stringify(rest); }; // eslint-disable-line no-unused-vars

/**
 * The placeholders the person put in a part, each with the text it stands for: worked out from the part as written
 * and as sent, so files and views made later from the same words keep them out too.
 */
export function redactionsOf(original, sent) {
  const tokens = sent.match(/<redacted:[^<>]{1,200}>/g) || [];
  if (!tokens.length) return [];
  const chunks = sent.split(/<redacted:[^<>]{1,200}>/g);
  const out = [];
  let at = original.indexOf(chunks[0]) + chunks[0].length;
  tokens.forEach((token, i) => {
    const next = chunks[i + 1];
    const end = next ? original.indexOf(next, at) : original.length;
    if (end > at) out.push({ text: original.slice(at, end), token });
    at = end + (next?.length || 0);
  });
  return out.filter((r) => r.text.trim()).sort((a, b) => b.text.length - a.text.length);
}
// A placeholder already in a text, as sent (<…>) or as a view shows one (‹…›): never scrubbed into again.
const PLACEHOLDER = /([<‹]redacted:[^<>‹›]{1,200}[>›])/;
/**
 * Replaces, in a text, each redacted value by its placeholder: as a whole value (not inside a longer word or
 * number), the longest first, and never inside a placeholder. A value of fewer than 3 letters or digits (a "6" in
 * "Customer messages (6)") identifies no one and isn't learnt: replaced everywhere, it would take every step
 * number, count and page id the assistant reads with it.
 */
export function scrubWith(redactions) {
  const tokens = new Map();
  for (const r of redactions) if (r.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 3 && !tokens.has(r.text)) tokens.set(r.text, r.token);
  if (!tokens.size) return (text) => String(text);
  const texts = [...tokens.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${texts.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  return (text) => String(text).split(PLACEHOLDER).map((part, i) => (i % 2 ? part : part.replace(re, (m) => tokens.get(m)))).join('');
}

/** A payload with synthetic text, for the tool-calling check (as Test the connection sends it). */
const synthetic = (text) => approve(prepare({ purpose: 'test', parts: [{ id: 't', kind: 'text', text }], compose: (s) => [{ role: 'user', content: s.t }] },
  { known: [], patterns: [], settings: effectiveSettings(), model: { ready: true, required: false } }));

/**
 * Is there tool calling? The check kept for this connection, or, when it was never checked, the check itself,
 * sent through the assistant's own fetch and kept (host.saveToolCalling). Resolves { ok, why? }.
 */
export async function ensureToolCalling(host, config) {
  const kept = await host.toolCalling();
  if (kept) return kept;
  const result = await checkToolCalling(synthetic('Call the report tool with the word OK.'), config, { fetchFn: config.fetch });
  await host.saveToolCalling(result, config);
  return result;
}

/**
 * A conversation with the assistant about the flow flowId. bundle: aquarium (extension/vendor/aquarium.js). host:
 *   config()              assistantConfig() afresh: throws when the assistant is off or the connection can't be used
 *   policy()              the policy now, checked again before every request
 *   toolCalling(), saveToolCalling(result, config)   the kept tool-calling check
 *   flow(), updateFlow(fn)                           the flow from storage, and a change to it (fn may throw)
 *   library()             { lib, flows: [{ path, flow }] } or null
 *   systems()             procedureSystems: { system id: address }
 *   notes                 { all(), put(path, text), remove(path) }; scan(text): the privacy model's spans, or []
 *   preview(request, { browser, tab, page })   redacted on this computer and approved: an approved payload or null.
 *                         With browser (a page read from the tab, page: its text as pageText() gave it) the person sees
 *                         it first, on the page itself where it can be (sidebar/look.js), else in the redaction preview
 *                         (lib/ai/boundary.js previewBeforeSend); anything else (the procedure, the
 *                         flow, notes, library files, what they typed or answered) goes as the settings redact it (approveUnseen)
 *   tab(), pageText(tab), readAllowed(url)           the page in the tab, read on this computer, and the site rules
 *   askUser({ question, options, multiple, answerTo })   { chosen: [options as shown], answer: their own words } or null
 *   askOpen({ request, page, system })   the person opens a page in their tab and says so: true, or null when they
 *                         skip it. With system (its first page, while no address for it is known here), their tab also
 *                         says where the system is, kept on this computer: { address }
 *   makeTemplate(pageId)  the page's ✦ template request (its own preview) and test: { found, test: { ok, failed } }
 *   modelReady()          whether the on-device privacy model is ready; confirmNote(path, text): without it, the
 *                         person sees a note before it is kept (true to keep it)
 *   caseOpen()            whether a case is open: the assistant does nothing while one runs, unless it is
 *                         grounding a route with that case (route.caseId, as caseOpen() returns its id)
 *   setCaseValue(k, v)    grounding with a case: the answer the person gave at a decision, put into the case
 *   onEvent(event)        what to show: { type: 'message' | 'tool' | 'change' | 'call' | 'usage' | 'refused' | 'failure' | 'error' | 'done', … }
 * systemPrompt: prompts/assistant.md. resumed: an earlier conversation on the flow ended unfinished (the
 * sidebar closed); the start says so, and that the draft holds what it changed. route: grounding one route with a
 * case (docs/plans/per-case-grounding.md), { answers: [{ field, value }], the case's answers so far, caseId }.
 */
export function createSession({ bundle, host, flowId, systemPrompt, resumed = false, route = null }) {
  const { Type, defineTool, text, configureAgent, resetAgent, runTurn } = bundle;
  const ledger = createLedger();
  const history = [];
  const changes = []; // what the assistant changed, newest last, for Undo: { tool, said, plain, before, after }
  const lookedAt = new Map(); // page id → its snapshot, /tab/<page>.txt: the text the person let in from the tab
  const confirmed = new Map(); // system id → the address the person set or confirmed in this conversation
  const previewed = new Map(); // library file → its text as let in
  const notesSeen = new Map(); // note → its text as let in (the start, a preview, or the assistant's own write)
  const allowedCalls = new Set(); // file tool calls the session let run: only their results are registered
  const notesWritten = new Map(); // note → the text the assistant wrote to it in this conversation
  const flowLines = new Map(); // a line of /flow/flow.md as it is now (scrubbed) → the line as the person let it in
  const redactions = []; // what the person redacted in any preview let in: kept out of everything registered later
  const pinned = {};
  // The route being grounded: the case's answers so far, and those the person gives as the assistant asks. Pages
  // made and tested (and visits with their address) when the conversation starts are locked: grounded for an
  // earlier route, they aren't changed by this one (decision 4).
  const grounding = {
    route: route ? { answers: (Array.isArray(route.answers) ? route.answers : []).filter((a) => isObj(a) && typeof a.field === 'string' && typeof a.value === 'string').map((a) => ({ field: a.field, value: a.value })), caseId: route.caseId || null } : null,
    locked: new Set(),
  };
  const lockable = (p) => (p.role === 'guide' ? !!p.url && !addressFromSystem(p) : ['input', 'output'].includes(p.role) && !!(p.draft && testCurrent(p.draft) && p.draft.tested?.ok));
  // A case open that isn't the one this conversation grounds a route with (caseOpen() gives its id, or true).
  const otherCaseOpen = async () => { const open = await host.caseOpen?.(); return !!open && !(grounding.route?.caseId && open === grounding.route.caseId); };
  // Pages to visit on this case's route, given only their system's address: the case goes through them, so the
  // address is theirs (docs/plans/visualise.md). Each change confirms them, as the route grows. With no case, only
  // those every case goes through: under no decision.
  const confirmRoute = (f) => confirmVisits(f, f.pages.filter((p) => routeMark(f, p, { route: grounding.route || { answers: [] } })?.mark === 'on').map((p) => p.id));
  const lockedWhy = (id) => `${tag(id)} is made and tested for an earlier route, so it is locked: leave it as it is`;
  let scrub = (t) => t;
  let procedureSent = '';
  let flowSent = {}; // the files of /flow/ as the person has let them in
  let controller = null;
  let closed = false;
  let started = false;
  let endpoint = '';
  // The conversation's size, measured from each answer (context.js): the last request's tokens (what the next one
  // is at least), all sent and received, and whether old page reads are trimmed (once past the limit, for good).
  const usage = { context: 0, input: 0, output: 0, cached: 0, cacheWrite: 0, requests: 0, trimming: false, trimmed: 0 };
  // What the conversation cost, for the eval (tests/tools/assistant-drive.mjs): each request's tokens, and each tool
  // call by its name (and a file tool's path) and whether it was refused. Never a call's arguments or result.
  const perRequest = [];
  const calls = [];
  const callsById = new Map();
  const refusedCall = (id, how) => { const c = callsById.get(id); if (c && !c.refused) c.refused = how; };
  let limits = { context: 200000, page: 8000 };
  const approvedPages = new Map(); // a page's address and text → the text as the person let it in: not asked again
  const threadId = `procedure-${flowId}-${Date.now()}`;
  const emit = (e) => { try { host.onEvent?.(e); } catch { /* the pane's drawing never stops the turn */ } };

  const doc = (flow) => (isObj(flow.procedure?.doc) ? flow.procedure.doc : null);
  // What the person redacted in a preview they let in (its text as written and as sent): from then on the same
  // words are replaced by the same placeholder in every tool result and file the assistant is given.
  const learn = (original, sent) => {
    redactions.push(...redactionsOf(String(original), String(sent)));
    redactions.sort((a, b) => b.text.length - a.text.length);
    scrub = scrubWith(redactions);
    ledger.setScrub(scrub);
  };
  // A one-part preview let in: its redactions learnt, and it admitted to the ledger. Returns the text as sent.
  const admitOne = (payload, original, source, label) => {
    learn(original, payload.messages[0].content);
    return ledger.admit(payload, source, label);
  };

  // ---------------------------------------------------------------- tools

  // A tool: its result registered in the ledger before the model sees it; a refusal said plainly; anything else
  // shown to the person, and the model told only that it failed. Nothing runs while a case is open.
  const tool = (name, description, parameters, run) => defineTool({
    name, label: name, description, parameters,
    execute: async (_id, args, signal) => {
      try {
        if (await otherCaseOpen()) throw new Refusal('A case is open: the assistant does nothing while a case runs');
        // Stop ends the turn at once: a tool still waiting (a page being tested, a page to open) is let go, and
        // what it says when it settles never reaches the conversation.
        const out = await untilStopped(run(args, signal), signal);
        emit({ type: 'tool', name, said: out, plain: plainWords(out, await host.flow().catch(() => ({}))) });
        return text(ledger.add('tool', name, out));
      } catch (e) {
        if (signal?.aborted) throw e;
        const refused = e instanceof Refusal;
        refusedCall(_id, refused ? 'tool' : 'failed');
        if (!refused) emit({ type: 'failure', name, error: e });
        else emit({ type: 'tool', name, said: e.message, plain: plainWords(e.message, await host.flow().catch(() => ({}))), refused: true });
        throw new Error(ledger.add('tool', name, refused ? e.message : `${name} didn’t work on this computer; the person has been told why`));
      }
    },
  });

  // What the person reads of what the model is told: the model is told ids and keys only (a page's name or a field's
  // label may be words the person typed since the start); the person reads page names, field labels and systems'
  // names for them.
  // pages: a page's id the model wrote bare in its own words (p-s4) is its name too.
  const plainWords = (said, ...rest) => {
    const pages = isObj(rest.at(-1)) && rest.at(-1).pages === true ? rest.pop().pages : false;
    const flows = rest;
    const names = new Map();
    const put = (k, v) => { if (typeof k === 'string' && k && !names.has(k)) names.set(k, v); };
    for (const f of flows) {
      for (const p of f.pages || []) put(p.id, `“${p.name}”`);
      for (const [k, fd] of Object.entries(f.fields || {})) put(k, fd.label || k);
      for (const sy of (isObj(f.procedure?.doc) && Array.isArray(f.procedure.doc.systems) ? f.procedure.doc.systems : [])) put(sy?.id, sy?.name || sy?.id);
    }
    // Only what the tools mark as an id or key (`p-s9`), in one pass, so a name put in is never itself replaced. What
    // the result goes on to tell the model to do next, naming a tool ("… (make_template) …"), isn't for the person.
    const text = pages ? String(said) : String(said).replace(/\.\s+[^.]*\([a-z]+(?:_[a-z]+)+\)[^.]*$/, '').replace(/the label you gave/g, 'the label');
    return text.replace(pages ? /`([^`\n]{1,80})`|(?<![\w-])(p-[\w-]{1,60})(?![\w-])/g : /`([^`\n]{1,80})`/g, (m, w, bare) => (typeof bare === 'string' ? names.get(bare) ?? bare : names.get(w) ?? w));
  };

  // A change to the flow, saved and kept for Undo: fn(flow) changes it and says what it did.
  // { named: 'before' }: the person reads the change with the pages' names as they were (a rename).
  const apply = async (name, fn, { named = 'after' } = {}) => {
    let said;
    let before;
    let after;
    await host.updateFlow((f) => {
      before = structuredClone(f);
      said = fn(f);
      confirmRoute(f);
      // A locked page, and the fields bound to it, stay as they were: the change is refused whole.
      for (const id of grounding.locked) {
        if (canonical(pageOf(before, id) || null) !== canonical(pageOf(f, id) || null)) throw new Refusal(lockedWhy(id));
        for (const [k, fd] of Object.entries(before.fields || {})) if (isObj(fd.bound) && fd.bound.page === id && canonical(fd) !== canonical(f.fields?.[k] || null)) throw new Refusal(`${tag(k)} is bound on ${tag(id)}, which is made and tested for an earlier route, so it is locked: leave it as it is`);
      }
      after = structuredClone(f);
    });
    const plain = named === 'before' ? plainWords(said, before, after) : plainWords(said, after, before);
    changes.push({ tool: name, said, plain, before, after });
    emit({ type: 'change', name, said, plain });
    return said;
  };
  // A change by one of the operations (lib/assistant/tools.js).
  const change = (name, args) => apply(name, (f) => OPERATIONS[name](f, args, { lookedAt, systems: host.systems() }));

  const tools = () => [
    tool('open_page', 'Ask the person to open a page in their tab, and wait until they say it is open; then you see it. Use it for every page you need, rather than asking in a message: you never open, click or type into a page yourself. page: the drafted page it is (its id). request: what to open and how to reach it, in a sentence or two. On the first page of a system, the person’s tab also tells you where the system is (its address’s shape). A page not made yet is made from their tab. What you see is kept as /tab/<page>.txt.',
      Type.Object({ page: Type.String({ description: 'The drafted page’s id' }), request: Type.String() }, { additionalProperties: false }), openPage),
    tool('make_template', 'Make a page that is open in the tab, in one call: give it a name, bind its values, and make its template (the person checks the request, and the page is tested). name: a short, plain name in your own words. values: each value the procedure names that the page shows, by its key, with the page’s words next to it, exactly as you saw them (a value refused is said, and the others are still bound). You are told what was done, how many fields the template found and whether the test passed.',
      Type.Object({ page: Type.String(), name: Type.Optional(Type.String()), values: Type.Optional(Type.Record(Type.String(), Type.String())) }, { additionalProperties: false }), makePage),
    tool('ask_user', `Ask the person something the procedure leaves out. options: answers to choose from (the person can always answer in their own words too). multiple: true when they may choose more than one. answerTo: where an email’s recipient goes, { page: an email page’s id, part: "to" or "cc" }, for a part the draft left empty: the person types the address, it stays on this computer and you are told only that it was set (no options with answerTo).${grounding.route ? ' decision: when grounding a route with a case, the key of a decision’s field, to ask which answer this case takes there: the person chooses one of its answers (give no options), it goes into the case, and the pages on the route follow from it.' : ''}`,

      Type.Object({ question: Type.String(), options: Type.Optional(Type.Array(Type.String())), multiple: Type.Optional(Type.Boolean()), answerTo: Type.Optional(Type.Object({ page: Type.String(), part: Type.String() }, { additionalProperties: false })), ...(grounding.route ? { decision: Type.Optional(Type.String()) } : {}) }, { additionalProperties: false }), askUser),
  ];

  // Where a system is, from the person's tab as they opened its first page: kept on this computer (the sidebar
  // did), given to the flow's pages for it, and its shape told to the model as the settings redact it.
  async function keepSystem(s, address) {
    const shape = `${s.name} is at ${addressShape(address)}`;
    const payload = await host.preview({ purpose: 'assistant-system', title: `Where ${s.name} is, as the assistant will see it`, parts: [{ id: 'shape', label: `${s.name}’s address, as its shape`, kind: 'text', text: shape }], compose: (x) => [{ role: 'user', content: x.shape }] });
    confirmed.set(s.id, address);
    await apply('open_page', (f) => {
      const before = new Set(f.pages.filter((p) => p.url).map((p) => p.id));
      useSystemAddress(f, s.id, address);
      const given = f.pages.filter((p) => p.url && !before.has(p.id)).map((p) => p.id);
      return `${tag(s.id)}’s address is kept${given.length ? `, and given to ${given.map(tag).join(', ')}` : ''}`;
    });
    if (!payload) return `The person kept where ${tag(s.id)} is on this computer and didn’t let you see its shape.`;
    return `${admitOne(payload, shape, 'answer', `Where ${s.name} is`)}.`;
  }

  async function openPage({ page, request }, signal) {
    const r = ledger.restore(request);
    if (!r.ok) throw new Refusal('The request holds a placeholder this conversation didn’t issue');
    const flow = await host.flow();
    const p = pageOf(flow, page);
    if (!p) throw new Refusal('There is no page with that id in the flow: the pages are in /flow/flow.md');
    if (grounding.locked.has(p.id) && p.role !== 'guide') throw new Refusal(lockedWhy(p.id));
    if (routeMark(flow, p, grounding)?.mark === 'other') throw new Refusal(`${tag(p.id)} is on another route, not the one this case takes: leave it for a case that takes it`);
    // A visit with its address: nothing to see or make there, and the person needn't open it.
    if (p.role === 'guide' && p.url) throw new Refusal(`${tag(p.id)} is a page to visit and its address is set: it needs no opening. Open the page to clip or the form it leads to`);
    // The first page of a system, while no address for it is known here: the person's tab says where it is.
    const sid = doc(flow) ? systemOf(flow, p) : null;
    const s = sid ? (doc(flow).systems || []).find((x) => x.id === sid) : null;
    const asks = s && !confirmed.has(s.id) && !p.url ? s : null;
    const reply = await host.askOpen({ request: plainWords(r.value, flow, { pages: true }), page, system: asks });
    if (!reply) throw new Refusal('The person didn’t open the page');
    signal?.throwIfAborted();
    let where = '';
    if (asks) {
      if (typeof reply.address !== 'string' || !reply.address) throw new Refusal(`The person didn’t say where ${tag(asks.id)} is`);
      where = `${await keepSystem(asks, reply.address)}\n\n`;
    }
    const seen = await takeSnapshot(page, signal);
    // A long page: its first lines now, the rest from its file.
    const lines = seen.split('\n');
    const max = limits.page * CHARS_PER_TOKEN;
    let shown = 0;
    for (let size = 0; shown < lines.length && size + lines[shown].length + 1 <= max; shown++) size += lines[shown].length + 1;
    shown = Math.max(shown, 1);
    const more = shown < lines.length ? `; lines 1 to ${shown} here: read the rest with read_file, offset ${shown + 1}` : '';
    // The same page made and tested on another route: this one starts from it (decision B).
    const twin = twinOf(await host.flow(), p);
    const labels = twin ? Object.entries(pageValues(await host.flow(), twin)).filter(([, v]) => typeof v === 'string' && v !== 'typed' && !/^found by/.test(v)) : [];
    const from = twin ? `\n\n${tag(p.id)} is the same page as ${tag(twin.id)}, made and tested on another route: start from it. Make ${tag(p.id)} with make_template with the same values, if this page shows them: ${JSON.stringify(Object.fromEntries(labels))}. ${tag(twin.id)} stays as it is.` : '';
    return `${where}The page in the tab, for ${tag(page)}, as the person let you see it, kept as /tab/${page}.txt (${lines.length} lines${more}):\n\n${lines.slice(0, shown).join('\n')}${from}`;
  }

  // The page in the tab, for a drafted page: read on this computer, shown to the person whole, and kept as
  // /tab/<page>.txt until the page is opened again. Returns its text as the person let it in.
  async function takeSnapshot(page, signal) {
    const flow = await host.flow();
    if (!pageOf(flow, page)) throw new Refusal('There is no page with that id in the flow: the pages are in /flow/flow.md');
    const tab = await host.tab();
    if (!tab || !/^https?:/.test(tab.url || '')) throw new Refusal('The tab isn’t showing a web page: ask the person to open the page (open_page)');
    const hosts = new Set();
    // Only the systems the person set or confirmed in this conversation: a remembered address may be out of date.
    for (const address of confirmed.values()) try { hosts.add(new URL(address).host); } catch { /* not an address */ }
    for (const p of flow.pages) if (p.url) try { hosts.add(new URL(p.url).host); } catch { /* not an address */ }
    if (!hosts.has(new URL(tab.url).host)) throw new Refusal('The tab isn’t on one of the flow’s systems: ask the person to open the page (open_page), saying how to reach it');
    if (!host.readAllowed(tab.url)) throw new Refusal('The site rules don’t let Power Loader read this page');
    const read = await host.pageText(tab);
    signal?.throwIfAborted();
    if (typeof read?.text !== 'string') throw new Refusal('Power Loader couldn’t read the page in the tab: ask the person to reload it, then ask again');
    // Its address's shape is the first line of what the person sees: nothing of it goes outside the preview.
    const original = `The page at ${addressShape(tab.url)}\n\n${read.text}`;
    // The whole page is let in once. The same page, unchanged, isn't asked about again.
    const known = `${tab.url}\u0000${original}`;
    let seen = approvedPages.get(known);
    if (seen === undefined) {
      const payload = await host.preview({ purpose: 'assistant-look', title: 'What the assistant will see of this page', parts: [{ id: 'page', label: 'The page in the tab', kind: 'text', text: original }], compose: (x) => [{ role: 'user', content: x.page }] }, { tab, browser: true, page: read.text });
      if (!payload) throw new Refusal('The person didn’t let you see the page');
      seen = admitOne(payload, original, 'look', 'A page in the tab');
      approvedPages.set(known, seen);
    }
    lookedAt.set(page, seen);
    return seen;
  }

  // A page's name as drafted: from its step's words (cut), or its kind's name. Only those, or a name the assistant
  // gave, are the assistant's to change: never one the person typed.
  function draftedName(flow, p) {
    if (p.nameBy === 'ai') return true;
    const name = String(p.name || '').replace(/…$/, '').trim();
    const steps = doc(flow) ? flattenSteps(doc(flow)) : [];
    const ids = Array.isArray(p.procedure) ? p.procedure : [];
    return !name || Object.values(ROLES).includes(name)
      || steps.some(({ step }) => ids.includes(step.id) && String(step.text).replace(/\s+/g, ' ').trim().startsWith(name));
  }

  // Whether a name holds a value the person kept from the model: one they redacted at the start, or one of the page's
  // (the placeholders in what was let in of it, restored here). A template carries its page's name, and its test
  // fails on a value of the page in it.
  const holdsKept = (page, n) => {
    const kept = placeholdersIn(lookedAt.get(page) || '').map((t) => ledger.restore(t)).filter((r) => r.ok).map((r) => r.value);
    return scrub(n) !== n || leaksIn(JSON.stringify(n), kept).length > 0;
  };

  // made: false, from a write to the page's file: not once its template is made, which carries the name and would
  // need the page open again to be tested.
  async function namePage({ page, name }, { made = true } = {}) {
    const flow = await host.flow();
    const p = pageOf(flow, page);
    if (!p) throw new Refusal('There is no page with that id in the flow');
    if (!made && p.draft) throw new Refusal(`${tag(p.id)}’s template is made, and carries its name: leave the name as it is (the person can change it in the flow builder)`);
    const n = String(name).replace(/\s+/g, ' ').trim();
    if (placeholdersIn(n).length || /redacted:/i.test(n)) throw new Refusal('A page’s name holds no redacted value');
    if (n.length < 2 || n.length > 60) throw new Refusal('A page’s name is 2 to 60 characters: a few plain words');
    if (!draftedName(flow, p)) throw new Refusal(`The person named ${tag(p.id)} themselves: leave its name`);
    // A template carries its page's name, and its test fails on a value of the page in it: said now, not after a
    // template made and failed. The page's values are the placeholders in what was let in of it, restored here.
    if (holdsKept(p.id, n)) throw new Refusal('That name holds words the person kept from you (a value shown as <redacted:…>), which a template must not carry: name it in other, plainer words');
    if (p.name === n) return `${tag(page)} is already called that`;
    return apply('name_page', (f) => {
      const q = pageOf(f, page);
      const drafted = q.drafted;
      renamePage(q, n);
      q.nameBy = 'ai';
      // A drafted page the assistant names is still as drafted: it can still be merged.
      if (drafted) q.drafted = true;
      return `${tag(page)} is now called “${n}”`;
    }, { named: 'before' });
  }

  // A write to a page's or a field's file: the operations its changed keys stand for (flowfiles.js), run in turn,
  // each saved and kept for Undo under its own name. A refused binding is said and the others go on; any other
  // refused stops the rest. When nothing was done, the write is refused. Returns what was done, for its result.
  async function writeFlowFile(path, text) {
    const flow = await host.flow();
    const at = flowPathOf(path);
    const given = Object.hasOwn(flowSent, path) ? flowSent[path] : at?.kind === 'page' ? null : undefined;
    if (given === undefined) throw new Refusal(at?.kind === 'field' ? 'There is no field with that key in the flow: the fields are in /flow/flow.md' : '/flow/ holds flow.md, pages/ and fields/: write a page’s or a field’s file');
    const ops = changesOf(flow, path, text, given);
    if (!ops.length) return 'Nothing changed: the keys you can set are as they were';
    const said = [];
    const notDone = [];
    let made = null;
    for (const op of ops) {
      const args = JSON.parse(JSON.stringify(op.args).replaceAll('"<new>"', JSON.stringify(made)));
      const ids = new Set((await host.flow()).pages.map((p) => p.id));
      try {
        said.push(op.name === 'name_page' ? await namePage(args, { made: false }) : await change(op.name, args));
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        emit({ type: 'tool', name: op.name, said: e.message, plain: plainWords(e.message, await host.flow().catch(() => ({}))), refused: true });
        if (['bind_value', 'mark_typed'].includes(op.name)) { notDone.push(`${tag(op.args.value)}: ${e.message}`); continue; }
        if (!said.length && !notDone.length) throw e;
        notDone.push(e.message);
        break;
      }
      made ||= (await host.flow()).pages.find((p) => !ids.has(p.id))?.id || null;
    }
    if (!said.length) throw new Refusal(notDone.length === 1 ? notDone[0] : `Nothing was done:\n${notDone.map((x) => `- ${x}`).join('\n')}`);
    return `${said.join('.\n')}.${notDone.length ? `\nNot done:\n${notDone.map((x) => `- ${x}`).join('\n')}` : ''}${made && at.kind === 'page' && !pageOf(flow, at.id) && made !== at.id ? `\nThe new page is ${tag(made)}: its file is ${pagePath(made)}.` : ''}`;
  }

  // make_template: the page's name and values first, each said, then its template. A refused value doesn't stop
  // the others; a refused name stops the template (a template carries its page's name).
  async function makePage({ page, name, values }) {
    const flow = await host.flow();
    const p = pageOf(flow, page);
    if (!p) throw new Refusal('There is no page with that id in the flow');
    // Made and tested, and nothing new to bind: only a new name, which the person can give it in the flow builder.
    const has = ([k, v]) => (isObj(flow.fields[k]?.bound) && flow.fields[k].bound.page === p.id && flow.fields[k].bound.label === v) || (v !== 'typed' && keysOf(p).includes(k)) || (v === 'typed' && flow.fields[k]?.bound === 'typed');
    if (name !== undefined && p.draft && testCurrent(p.draft) && p.draft.tested?.ok && Object.entries(values || {}).every(has)) {
      throw new Refusal(`${tag(p.id)} is made and tested, and its values are as they were: only its name would change. Leave the name as it is: the person can change it in the flow builder`);
    }
    if (grounding.locked.has(p.id)) throw new Refusal(lockedWhy(p.id));
    const said = [];
    const notDone = [];
    const refused = async (name, e) => {
      if (!(e instanceof Refusal)) throw e;
      emit({ type: 'tool', name, said: e.message, plain: plainWords(e.message, await host.flow().catch(() => ({}))), refused: true });
      return e.message;
    };
    let named = true;
    if (name !== undefined) {
      try { said.push(await namePage({ page: p.id, name })); } catch (e) {
        const why = await refused('name_page', e);
        notDone.push(`Its name: ${why}`);
        // A name its template would carry: the page keeps the name it had, and its template is made with that, unless
        // that one holds a kept value too. The person's own name, or a bad length, is left as it is.
        if (/kept from you|redacted value/.test(why)) {
          named = !holdsKept(p.id, (pageOf(await host.flow(), p.id) || p).name);
          if (named) notDone.push(`It keeps the name it had, and its template is made with it. Leave the name as it is: the person can change it in the flow builder`);
        }
      }
    }
    const bound = [];
    for (const [key, label] of Object.entries(values || {})) {
      try {
        await (label === 'typed' ? change('mark_typed', { value: key }) : change('bind_value', { value: key, page: p.id, label }));
        bound.push(key);
      } catch (e) { notDone.push(`${tag(key)}: ${await refused(label === 'typed' ? 'mark_typed' : 'bind_value', e)}`); }
    }
    if (bound.length) said.push(`Bound: ${bound.map(tag).join(', ')}`);
    const no = notDone.length ? `\nNot done:\n${notDone.map((x) => `- ${x}`).join('\n')}` : '';
    if (!named) {
      if (!said.length) throw new Refusal(notDone.join('\n'));
      return `${said.join('.\n')}.${no}\nNo template made: give the page another name with make_template.`;
    }
    const made = await makeTemplate({ page: p.id });
    const now = await host.flow();
    // Bound here and not found: said plainly, while the page is still open to try again.
    const finds = new Set(keysOf(pageOf(now, p.id) || {}));
    const missed = bound.filter((k) => values[k] !== 'typed' && !finds.has(k) && isObj(now.fields[k]?.bound) && now.fields[k].bound.page === p.id);
    const miss = missed.length ? `\nIts template doesn’t find ${keysSaid(now, missed)}, though bound: make_template again now, while the page is open, with the same values.` : '';
    return `${said.length ? `${said.join('.\n')}.\n` : ''}${made}${miss}${no}\n${checksLeft(now)}`;
  }
  // The flow's checks after a change, by code and where (ids and keys the model may be told, never the words of a
  // check, which can hold the person's): so the model needn't read /flow/flow.md after each page.
  function checksLeft(flow) {
    let issues;
    try { issues = validateFlow(flow); } catch { return 'The checks are in /flow/flow.md.'; }
    if (!issues.length) return 'Checks left in the flow: none.';
    const said = issues.map((i) => {
      const key = i.key ? keysSaid(flow, [i.key]) : '';
      return `${LEVEL_WORD[i.level] ?? 'warning'} ${i.code}${i.pageId || key ? ` (${[i.pageId ? tag(i.pageId) : '', key].filter(Boolean).join(', ')})` : ''}`;
    });
    return `Checks left in the flow (${issues.length}; /flow/flow.md says what each is): ${said.slice(0, 12).join('; ')}${issues.length > 12 ? '; …' : ''}.`;
  }

  async function makeTemplate({ page }) {
    const flow = await host.flow();
    const p = pageOf(flow, page);
    if (!p) throw new Refusal('There is no page with that id in the flow');
    if (!['input', 'output'].includes(p.role)) throw new Refusal(`${tag(p.id)} isn’t a page to clip or a form to fill: it has no template`);
    const out = await host.makeTemplate(p.id);
    // Field keys (the sidebar maps a form's boxes to its fields), never anything else.
    const failed = new Set((out.test?.failed || []).filter((k) => Object.hasOwn(flow.fields, k)));
    let unbound = [];
    const bound = (f) => Object.keys(f.fields).filter((k) => failed.has(k) && isObj(f.fields[k].bound) && f.fields[k].bound.page === p.id);
    if (bound(await host.flow()).length) {
      await apply('make_template', (f) => {
        unbound = bound(f);
        for (const k of unbound) delete f.fields[k].bound;
        return `Unbound ${keysSaid(flow, unbound)}: the test of ${tag(p.id)} failed for ${unbound.length === 1 ? 'it' : 'them'}`;
      });
    }
    // Which fields it finds, by the keys the model may be told (the others counted), so it can tell what is missing.
    const finds = keysOf(pageOf(await host.flow(), p.id) || {});
    // Words from the page in the template: the page's name, which the assistant can change, or the template itself.
    const leak = !out.test?.leaks ? '' : out.test.inName
      ? ` Words on the page are in ${tag(p.id)}’s name, which its template carries and must not: make_template again with a name of other words (not the page’s heading or anything it shows).`
      : ' Words on the page are in its template: make_template again.';
    return `Template made for ${tag(p.id)}: ${out.found} field${out.found === 1 ? '' : 's'} found${finds.length ? ` (it finds ${keysSaid(flow, finds)})` : ''}. ${out.test?.ok ? 'The test passed.' : `The test failed${failed.size ? ` for ${keysSaid(flow, [...failed])}` : ''}.`}${unbound.length ? ` Unbound: ${keysSaid(flow, unbound)}.` : ''}${leak}`;
  }
  // Field keys the model may be told: a procedure value's, or one in a line of /flow/flow.md the person let in. Any
  // other (a field the person added since, whose key may be their words) is only counted.
  function keysSaid(flow, keys) {
    const values = new Set((doc(flow)?.values || []).map((v) => v.id));
    const inLines = (k) => [...flowLines.values()].some((l) => l.split(/[^\w-]+/).includes(k));
    const named = keys.filter((k) => values.has(k) || inLines(k));
    const others = keys.length - named.length;
    return [...named.map(tag), ...(others ? [`${others} other field${others === 1 ? '' : 's'}`] : [])].join(', ');
  }

  async function askUser({ question, options, multiple = false, answerTo, decision }) {
    const q = ledger.restore(question);
    if (!q.ok) throw new Refusal('The question holds a placeholder this conversation didn’t issue');
    if (decision !== undefined) return askDecision(q.value, decision);
    let target = null;
    if (answerTo !== undefined) {
      if (options?.length) throw new Refusal('An email’s recipient is typed by the person: ask with answerTo and no options');
      const flow = await host.flow();
      const p = pageOf(flow, answerTo.page);
      if (!p || p.role !== 'email') throw new Refusal('answerTo must name an email page');
      if (!['to', 'cc'].includes(answerTo.part)) throw new Refusal('answerTo.part is "to" or "cc"');
      if (!p.drafted) throw new Refusal(`${tag(p.id)} was changed by the person: they set its recipients themselves`);
      if (String(p.email?.[answerTo.part] || '').trim()) throw new Refusal(`${tag(p.id)}’s ${answerTo.part === 'to' ? 'recipient' : 'copy'} is already set`);
      target = { page: p.id, part: answerTo.part };
    }
    // The person reads pages by their names, in the question and its options; the option chosen goes back to the
    // model as it wrote it.
    const now = await host.flow().catch(() => ({}));
    const shown = plainWords(q.value, now, { pages: true });
    const offered = target ? [] : options || [];
    const plain = offered.map((o) => plainWords(o, now, { pages: true }));
    const reply = await host.askUser({ question: shown, options: plain, multiple: !!multiple && !target && offered.length > 1, answerTo: target });
    // { chosen: the options chosen, as shown; answer: their own words }. An answer that is an option's words is
    // that option.
    const own = typeof reply?.answer === 'string' ? reply.answer.trim() : '';
    const said = [...new Set([...(Array.isArray(reply?.chosen) ? reply.chosen : []), ...(plain.includes(own) ? [own] : [])])];
    const picked = said.map((c) => offered[plain.indexOf(c)]).filter((o) => o !== undefined);
    const words = plain.includes(own) ? '' : own;
    if (!picked.length && !words) throw new Refusal('The person didn’t answer');
    const answer = words || picked[0];
    if (target) {
      const list = answer.split(/[,;]\s*/).filter(Boolean);
      if (!list.length || !list.every(isAddress)) throw new Refusal('The answer isn’t email addresses');
      await apply('ask_user', (f) => {
        const p = pageOf(f, target.page);
        p.email = { ...(p.email || {}), [target.part]: list.join(', ') };
        p.emailBy = { ...(isObj(p.emailBy) ? p.emailBy : {}), [target.part]: 'ai' };
        return `${tag(target.page)}’s ${target.part === 'to' ? 'recipient' : 'copy'} is set from the person’s answer`;
      });
      return `Set: the person gave the ${target.part === 'to' ? 'recipient' : 'copy'} of ${tag(target.page)}. It stays on this computer.`;
    }
    const chose = picked.length ? `The person chose ${picked.map((o) => `“${o}”`).join(' and ')}` : '';
    if (!words) return chose;
    const payload = await host.preview({ purpose: 'assistant-answer', title: 'Your answer, as the assistant will see it', parts: [{ id: 'answer', label: 'Your answer', kind: 'text', text: words }], compose: (s) => [{ role: 'user', content: s.answer }] });
    if (!payload) throw new Refusal('The person didn’t send their answer');
    return `${chose ? `${chose}, and answered` : 'The person answered'}: ${admitOne(payload, words, 'answer', 'Your answer')}`;
  }

  // Which answer the case takes at a decision on the route: the decision's own answers to choose from, never the
  // person's own words, and never worked out from a page. The answer goes into the case and onto the route.
  async function askDecision(question, key) {
    if (!grounding.route) throw new Refusal('decision is for grounding a route with a case: there is no case to answer it');
    const flow = await host.flow();
    const f = flow.fields[key];
    const decides = flow.pages.some((p) => (p.step?.when ? [p.step.when].flat() : []).some((w) => w?.field === key && w.is === 'equals'));
    if (!f || !f.options?.length || !decides) throw new Refusal(`${tag(key)} isn’t a decision’s field: decision is the key of the field a decision sets`);
    if (grounding.route.answers.some((a) => a.field === key)) throw new Refusal(`The case has answered ${tag(key)} already: ${JSON.stringify(grounding.route.answers.find((a) => a.field === key).value)}`);
    const shown = plainWords(question, flow, { pages: true });
    const reply = await host.askUser({ question: shown, options: [...f.options], multiple: false });
    const own = typeof reply?.answer === 'string' ? reply.answer.trim() : '';
    const value = [...(Array.isArray(reply?.chosen) ? reply.chosen : []), own].find((x) => f.options.includes(x));
    if (!value) throw new Refusal(reply ? 'The person’s answer isn’t one of the decision’s answers' : 'The person didn’t answer');
    grounding.route.answers.push({ field: key, value });
    await host.setCaseValue?.(key, value);
    await host.updateFlow((fl) => { confirmRoute(fl); });
    const now = await host.flow();
    const on = now.pages.filter((p) => ['on', 'if'].includes(routeMark(now, p, grounding)?.mark) && !grounding.locked.has(p.id)).map((p) => tag(p.id));
    return `The case answers “${value}” for ${tag(key)}${grounding.route.caseId ? ', put into the case' : ''}. Pages on this route not locked now: ${on.join(', ') || 'none'}.`;
  }

  // ---------------------------------------------------------------- the filesystem

  const libFiles = async () => {
    const l = host.library();
    const files = l ? libraryFiles(l.lib, l.flows) : {};
    for (const [path, sent] of previewed) files[path] = sent;
    return files;
  };
  // The notes, each the assistant has seen as it was let in (a preview may have redacted some of it).
  const notesView = {
    all: async () => ({ ...(await host.notes.all()), ...Object.fromEntries(notesSeen) }),
    put: async (path, t) => { await host.notes.put(path, t); notesSeen.set(path, t); notesWritten.set(path, t); },
    remove: async (path) => { await host.notes.remove(path); notesSeen.delete(path); },
  };
  const checkNote = async (path, t) => {
    const all = await host.notes.all();
    const problem = await noteProblem(path, t, { scan: host.scan || (async () => []), count: otherNotes(all, path) });
    if (problem) throw new Error(problem);
    // A note that replaces one the assistant didn't write in this conversation (the person's, or an earlier
    // conversation's they have kept) is always shown first; without the on-device model, so is every note, as the
    // patterns alone can miss a name.
    const replaces = Object.hasOwn(all, path) && notesWritten.get(path) !== all[path];
    if ((replaces || !(await host.modelReady?.())) && !(await host.confirmNote(path, t, { replaces }))) throw new Error('The person didn’t keep the note');
  };
  // Writes, and the calls on the tab, run one at a time in the order made, so a backend's write knows the call it is
  // for. Held around the tool's execution only: pi runs every call's beforeToolCall before it executes any of them.
  let writing = null; // the write call running now: its id
  let writeLock = Promise.resolve();
  const aroundToolCall = async ({ toolName, toolCallId }, run) => {
    if (!IN_ORDER.includes(toolName)) return run();
    const before = writeLock;
    let release;
    writeLock = new Promise((r) => { release = r; });
    await before;
    if (WRITES.includes(toolName)) writing = toolCallId;
    try { return await run(); } finally { writing = null; release(); }
  };
  // A write refused is said in the write's result, not as an error: counted as a refused call all the same.
  const checkedNote = async (path, t) => {
    try { await checkNote(path, t); } catch (e) { refusedCall(writing, 'tool'); throw e; }
  };
  // /flow/: its files as the person has let them in; a write to a page's or a field's file changes the flow.
  const flowSaid = new Map(); // write call id → what it did, for its result
  const flowBackend = () => ({
    ...filesBackend('/flow', async () => flowSent),
    async writeBytes(path, bytes) {
      const id = writing;
      try {
        flowSaid.set(id, await writeFlowFile(norm(path), new TextDecoder().decode(bytes)));
      } catch (e) {
        refusedCall(id, 'tool');
        throw e instanceof Refusal ? new Error(e.message) : e;
      }
    },
    async mkdir() {},
    async delete() { throw new Error('A page goes only by merging it into another (its steps added to that page’s file); the person removes anything else'); },
  });
  const mounts = () => [
    { path: '/procedure', backend: filesBackend('/procedure', async () => ({ '/procedure/procedure.md': procedureSent })) },
    { path: '/flow', backend: flowBackend() },
    { path: '/tab', backend: filesBackend('/tab', async () => Object.fromEntries([...lookedAt].map(([id, t]) => [`/tab/${id}.txt`, t]))) },
    { path: '/library', backend: filesBackend('/library', libFiles, (p) => previewed.has(p)) },
    { path: '/memory', backend: notesBackend(notesView, checkedNote, (p) => notesSeen.has(p)) },
  ];
  const upper = () => closedBackend();

  // Lines of /flow/ the person has let in: each line as it is (scrubbed) and as they let it in.
  const letInLines = (now, sent) => {
    const a = now.split('\n');
    const b = sent.split('\n');
    if (a.length === b.length) a.forEach((l, i) => flowLines.set(l, b[i]));
    for (const l of b) flowLines.set(l, l);
  };
  // The files of /flow/ as they are now, with what the person hasn't let in let in first (redacted): a line is new
  // unless that exact line was let in before, at the start or in an earlier preview (a page they renamed, a label
  // they typed, words moved about). Nothing the model wrote and no tool's answer counts as let in. False when they
  // refuse.
  async function refreshFlow(signal) {
    const files = Object.entries(flowFiles(await host.flow(), { snapshots: new Set(lookedAt.keys()), grounding })).map(([path, t]) => [path, scrub(t).split('\n')]);
    const fresh = [...new Set(files.flatMap(([, lines]) => lines).filter((l) => !flowLines.has(l)))];
    if (fresh.length) {
      const original = fresh.join('\n');
      const payload = await host.preview({ purpose: 'assistant-flow', title: 'What’s new in the flow since the assistant saw it', parts: [{ id: 'lines', label: 'New in /flow/', kind: 'text', text: original }], compose: (x) => [{ role: 'user', content: x.lines }] });
      signal?.throwIfAborted();
      if (!payload) return false;
      // A line the person let in before, changed since, holds the placeholders this conversation issued for what they
      // redacted: the boundary neutralises any placeholder it is given, so those are put back as issued.
      const ours = redactions.map((r) => r.token).filter((t) => original.includes(t));
      const sent = ours.reduce((x, t) => x.replaceAll(`‹${t.slice(1)}`, t), payload.messages[0].content);
      if (sent.split('\n').length !== fresh.length) return false;
      admitOne({ ...payload, messages: [{ ...payload.messages[0], content: sent }, ...payload.messages.slice(1)] }, original, 'file', '/flow/: what’s new');
      letInLines(original, sent);
    }
    flowSent = Object.fromEntries(files.map(([path, lines]) => [path, lines.map((l) => flowLines.get(l) ?? flowLines.get(scrub(l))).join('\n')]));
    return true;
  }
  // A file shown to the person the first time it is read: its text as they let it in, or null.
  async function previewFile(path, original, signal) {
    const payload = await host.preview({ purpose: 'assistant-file', title: path.startsWith('/memory/') ? 'A note the assistant asks to read' : 'A library file the assistant asks to read', parts: [{ id: 'file', label: path, kind: 'text', text: original }], compose: (s) => [{ role: 'user', content: s.file }] });
    signal?.throwIfAborted();
    if (!payload) return null;
    admitOne(payload, original, 'file', path);
    return payload.messages[0].content;
  }
  // The files below a folder that aren't let in yet: grep doesn't search them, and says which.
  async function notLetIn(dir) {
    const lib = Object.keys(await libFiles()).filter((p) => !previewed.has(p));
    const notes = Object.keys(await host.notes.all()).filter((p) => !notesSeen.has(p));
    return [...lib, ...notes].filter((p) => dir === '/' || within(dir, p)).sort();
  }
  const TAB = /^\/tab\/([^/]+)\.txt$/;

  // Before a call, on the path as aquarium resolves it: writes only to notes and to the flow's pages and fields,
  // refused before anything is read; a library file or a note shown to the person the first time it is read; a
  // page's snapshot taken and shown on its first read, when open_page didn't take one; what's new in /flow/ shown
  // before it is read or written; an argument with a placeholder this conversation didn't issue refused. Only a call
  // let through here has its result registered.
  const blockCall = (id, reason) => { refusedCall(id, 'blocked'); return { block: true, reason: ledger.add('tool', 'refusal', reason) }; };
  // A preview waiting for the person when Stop is pressed is let go with the turn.
  const beforeToolCall = (c, signal) => untilStopped(checkToolCall(c, signal), signal);
  async function checkToolCall({ toolName, toolCallId, args }, signal) {
    const call = { name: toolName, ...(FILE_TOOLS.includes(toolName) ? { path: norm(toolName === 'glob' ? '/' : args?.file_path ?? args?.path ?? '/') } : {}), refused: null };
    calls.push(call);
    callsById.set(toolCallId, call);
    emit({ type: 'call', ...call });
    const strings = [];
    const walk = (v) => { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
    walk(args);
    const block = (reason) => blockCall(toolCallId, reason);
    if (strings.some((x) => placeholdersIn(x).length && !ledger.restore(x).ok)) return block('That holds a placeholder this conversation didn’t issue');
    if (!FILE_TOOLS.includes(toolName)) return undefined;
    if (await otherCaseOpen()) return block('A case is open: the assistant does nothing while a case runs');
    const path = call.path;
    if (WRITES.includes(toolName) && !within('/memory', path) && !within('/flow/pages', path) && !within('/flow/fields', path)) {
      return block(path === INDEX ? '/flow/flow.md is read-only: change a page in /flow/pages/ or a field in /flow/fields/' : 'Only notes in /memory/, and the pages and fields in /flow/, can be written');
    }
    // A note is never replaced unread: the assistant reads it first (read_file).
    if (toolName === 'write_file' && within('/memory', path) && !notesSeen.has(path) && Object.hasOwn(await host.notes.all(), path)) return block('That note is kept already and hasn’t been read in this conversation: read it first (read_file)');
    if ((within('/flow', path) || path === '/') && !(await refreshFlow(signal))) return block('The person didn’t let you see what’s new in the flow');
    if (['read_file', 'edit_file'].includes(toolName)) {
      if (within('/library', path) && !previewed.has(path)) {
        const lib = await libFiles();
        if (Object.hasOwn(lib, path)) {
          const sent = await previewFile(path, lib[path], signal);
          if (sent === null) return block('The person didn’t let you read that file');
          previewed.set(path, sent);
        }
      }
      if (within('/memory', path) && !notesSeen.has(path)) {
        const notes = await host.notes.all();
        if (Object.hasOwn(notes, path)) {
          const sent = await previewFile(path, notes[path], signal);
          if (sent === null) return block('The person didn’t let you read that note');
          notesSeen.set(path, sent);
        }
      }
    }
    // A page's snapshot, read before open_page took one: taken from the tab now, with the same checks.
    const tab = TAB.exec(path);
    if (toolName === 'read_file' && tab && !lookedAt.has(tab[1])) {
      try { await takeSnapshot(tab[1], signal); } catch (e) { if (e instanceof Refusal) return block(e.message); throw e; }
    }
    allowedCalls.add(toolCallId);
    return undefined;
  }
  // After a file tool the session let run: what it returned was read through the backends, which serve only what the
  // person let in, so it is registered, with what they redacted at the start kept out. A write to the flow says what
  // it did; grep says which files it didn't search.
  async function afterToolCall({ toolName, toolCallId, result, isError }) {
    if (isError) refusedCall(toolCallId, 'error');
    const call = callsById.get(toolCallId);
    if (!FILE_TOOLS.includes(toolName) || !allowedCalls.delete(toolCallId)) return undefined;
    if ((result.content || []).some((c) => c.type !== 'text')) return { content: [{ type: 'text', text: ledger.add('tool', toolName, 'The assistant never reads pictures') }], isError: true };
    let t = (result.content || []).map((c) => c.text).join('');
    if (flowSaid.has(toolCallId)) { t = flowSaid.get(toolCallId); flowSaid.delete(toolCallId); }
    if (toolName === 'grep') {
      const skipped = await notLetIn(call.path);
      if (skipped.length) t += `\n\nNot searched, as the person hasn’t let ${skipped.length === 1 ? 'it' : 'them'} in yet (read_file shows ${skipped.length === 1 ? 'it' : 'each'} to them first): ${skipped.join(', ')}`;
    }
    const kept = ledger.add('file', toolName, t);
    return kept === (result.content || []).map((c) => c.text).join('') ? undefined : { content: [{ type: 'text', text: kept }] };
  }

  // Every request: the policy now (the organisation may have turned the assistant off, or changed what is
  // allowed), then the ledger check. A refusal stops the turn and sends nothing.
  async function beforeRequest({ context }, signal) {
    // Stopped: nothing more is sent, and there is nothing to check.
    if (signal?.aborted) return;
    try {
      const policy = await host.policy();
      if (!assistantAllowed(policy)) throw new Refused(ASSISTANT_OFF_TEXT.toLowerCase());
      try { checkAllowed(policy, 'gateway.baseUrl', endpoint); } catch (e) { throw new Refused(e.message); }
      // Past the limit: old page reads trimmed before the check (only words taken out), in this request only.
      if (usage.trimming) {
        const done = donePages(await host.flow().catch(() => null));
        const { messages, trimmed } = trimReads(context.messages, done, (page, why) => ledger.add('tool', 'trimmed', `[Trimmed to keep the conversation short: what you read of ${tag(page)}, ${why === 'done' ? 'whose page is made and tested' : 'which you read again later'}. Read /tab/${page}.txt again if you need it.]`));
        context.messages = messages;
        if (trimmed !== usage.trimmed) { usage.trimmed = trimmed; emit({ type: 'usage', usage: { ...usage } }); }
      }
      checkRequest(ledger, context.messages, { pinned, role: systemPrompt });
    } catch (e) {
      const refused = e instanceof Refused ? e : new Refused('the check before sending failed');
      emit({ type: 'refused', why: refused.message });
      throw refused;
    }
  }

  // ---------------------------------------------------------------- turns

  // An answer's usage: the conversation is now at least this long. Past the limit, old page reads are trimmed from
  // then on.
  function measured({ input, output, cached = 0, cacheWrite = 0 }) {
    Object.assign(usage, {
      context: input + output, input: usage.input + input, output: usage.output + output,
      cached: usage.cached + cached, cacheWrite: usage.cacheWrite + cacheWrite, requests: usage.requests + 1,
    });
    perRequest.push({ input, cached, cacheWrite, output });
    if (usage.context >= limits.context) usage.trimming = true;
    emit({ type: 'usage', usage: { ...usage, limit: limits.context } });
  }

  async function turn(message) {
    // The connection and the policy afresh for every turn: Settings or the organisation may have changed them.
    const config = await host.config();
    endpoint = config.endpoint;
    limits = { context: Number(config.assistantContextTokens) || 200000, page: Number(config.assistantPageTokens) || 8000 };
    resetAgent();
    configureAgent({
      model: config.model, api: config.api, apiBase: config.apiBase, apiKey: config.apiKey || undefined, fetch: meteredFetch(config.fetch, measured),
      builtinTools: BUILTINS, systemPrompt, tools: tools(), mounts, upperBackend: upper,
      beforeRequest, beforeToolCall, afterToolCall, aroundToolCall,
    });
    controller = new AbortController();
    const user = { id: `u-${history.length}`, role: 'user', content: message, createdAt: Date.now() };
    const before = history.length;
    history.push(user);
    const said = new Map();
    let error = null;
    try {
      for await (const e of runTurn(history.slice(0, before), message, threadId, undefined, { signal: controller.signal })) {
        if (e.type === 'message' && ['assistant', 'tool'].includes(e.message.role)) said.set(e.message.id, e.message);
        if (e.type === 'message_delta') emit({ type: 'delta', id: e.id, delta: e.delta });
        if (e.type === 'message' && e.message.role === 'assistant' && e.message.content) emit({ type: 'message', id: e.message.id, text: e.message.content, plain: plainWords(e.message.content, await host.flow().catch(() => ({})), { pages: true }) });
        if (e.type === 'error') error = e.error;
      }
    } finally { controller = null; }
    // A call Stop let go of has only the error it was stopped with: the conversation says so instead, in words the
    // ledger holds, so the next message can be sent.
    const stoppedHere = (m) => m.role === 'tool' && m.isError && !ledger.has(typeof m.content === 'string' ? m.content : '');
    for (const m of said.values()) {
      if (stoppedHere(m)) said.set(m.id, { ...m, content: ledger.add('tool', m.name || 'tool', 'The person pressed Stop before this finished, so you weren’t told what it did. Read the flow before doing it again, and only if they ask.') });
    }
    history.push(...said.values());
    if (closed) return { ok: false };
    if (error) emit({ type: 'error', error });
    emit({ type: 'done' });
    return { ok: !error, error };
  }

  const session = {
    ledger, history, changes, lookedAt,
    /** The conversation's size: { context, input, output, requests, trimming, trimmed, limit }. */
    get usage() { return { ...usage, limit: limits.context }; },
    /** What the conversation cost: { usage, requests: [{ input, cached, cacheWrite, output }], calls: [{ name, path?, refused }] }. */
    get metrics() { return { usage: { ...usage, limit: limits.context }, requests: perRequest.map((r) => ({ ...r })), calls: calls.map((c) => ({ ...c })) }; },
    get busy() { return !!controller; },
    get started() { return started; },
    get closed() { return closed; },
    /**
     * Start: the tool-calling check when this connection was never checked (no tool calling: refused, nothing
     * else sent), then the one preview of what the assistant starts from, then the first turn. A start that is
     * refused or fails ends the conversation.
     */
    async start() {
      try {
        const r = await begin();
        if (!started) session.close();
        return r;
      } catch (e) { session.close(); throw e; }
    },
    /** A message the person typed: redacted as the settings say before it is sent. Only once the start was let in. */
    async send(words) {
      if (!started || closed) throw new Error('The assistant hasn’t started: open it again');
      const payload = await host.preview({ purpose: 'assistant-message', title: 'Your message, as the assistant will see it', parts: [{ id: 'message', label: 'Your message', kind: 'text', text: String(words) }], compose: (s) => [{ role: 'user', content: s.message }] });
      if (!payload) return { ok: false, why: 'Cancelled. Nothing was sent.' };
      return turn(admitOne(payload, String(words), 'message', 'Your message'));
    },
    stop() { controller?.abort(); },
    /** Why Undo can't run on the flow as it is now, or null. */
    undoBlocked(flow) {
      const last = changes.at(-1);
      if (!last) return 'The assistant hasn’t changed anything';
      if (!flow || flowState(flow) !== flowState(last.after)) return 'The flow has changed since the assistant’s last change: undo your own changes first, or change it back by hand';
      return null;
    },
    /** Undo the assistant's last change, when the flow is still as it left it. */
    async undo() {
      const last = changes.at(-1);
      if (!last) throw new Error('The assistant hasn’t changed anything');
      await host.updateFlow((f) => {
        const why = session.undoBlocked(f);
        if (why) throw new Error(why);
        for (const k of Object.keys(f)) delete f[k];
        Object.assign(f, structuredClone(last.before));
      });
      changes.pop();
      return last;
    },
    /** End the conversation: nothing of it is kept, the ref maps included. Only notes last. */
    close() {
      closed = true;
      controller?.abort();
      ledger.clear();
      history.length = 0;
      lookedAt.clear();
      previewed.clear();
      notesSeen.clear();
      notesWritten.clear();
      flowLines.clear();
      redactions.length = 0;
      scrub = (t) => t;
      allowedCalls.clear();
      changes.length = 0;
    },
  };

  async function begin() {
    const config = await host.config();
    const calling = await ensureToolCalling(host, config);
    if (!calling.ok) return { ok: false, why: `No tool calling with this connection: ${calling.why}. The assistant isn’t offered.`, noTools: true };
    const flow = await host.flow();
    const proc = doc(flow);
    if (!proc) return { ok: false, why: 'This flow keeps no copy of its procedure, so the assistant can’t work on it' };
    for (const p of flow.pages) if (lockable(p)) grounding.locked.add(p.id);
    const notes = await host.notes.all();
    const l = host.library();
    const systemNotes = (proc.systems || []).flatMap((s) => {
      const mine = notes[systemNotePath(s.id)];
      const shared = (l?.lib?.context || []).find((c) => c.path === `context/systems/${s.id}.md`);
      return [mine ? { path: systemNotePath(s.id), text: mine } : null, shared ? { path: `/library/${shared.path}`, text: shared.text, library: true } : null].filter(Boolean);
    });
    // Named by the library's source it comes from, when it has one.
    const source = flow.procedure.from === 'library' ? (l?.lib?.procedures || []).find((b) => b.id === proc.id)?.source?.name || '' : '';
    // The library's other procedures in its group, by name, so a library flow made from one is found as an example.
    const group = groupOf(proc, l?.lib?.groups);
    const others = group ? (l?.lib?.procedures || []).filter((b) => b.id !== proc.id && b.doc.group === group.id).map((b) => ({ id: b.id, name: b.name })) : [];
    // The other files there are to read, by path, so the first turns aren't spent listing folders.
    const given = new Set(systemNotes.map((n) => n.path));
    const more = [...Object.keys(notes), ...Object.keys(l ? libraryFiles(l.lib, l.flows) : {})].filter((x) => !given.has(x)).sort();
    const parts = [
      { id: 'procedure', label: 'The procedure', kind: 'text', text: procedureText(proc, { source, group, others }) },
      { id: 'draft', label: 'The draft flow', kind: 'text', text: flowIndex(flow, grounding) },
      ...systemNotes.map((n, i) => ({ id: `note${i}`, label: `Notes: ${n.path}`, kind: 'text', text: n.text })),
      { id: 'files', label: 'Other files the assistant can read', kind: 'text', text: [...(Object.keys(notes).length ? [] : ['- /memory/: no notes yet']), ...more.map((x) => `- ${x}`)].join('\n') || '- none' },
    ];
    let sent = null;
    const payload = await host.preview({
      purpose: 'assistant-start', title: 'What the assistant starts from', parts,
      compose: (s) => {
        sent = s;
        return [{ role: 'user', content: [
          resumed
            ? 'Help me carry on grounding this draft flow. An earlier conversation with you about it ended before we finished (the sidebar closed), and you don’t have it: the draft below is the flow as it is now, with what you changed then. Carry on from there, without redoing what is done. Here is what I let you see.'
            : grounding.route ? 'Help me ground this draft flow along the route a case of mine takes: the pages on it that aren’t grounded yet. Pages grounded for earlier routes are locked. Here is what I let you see.' : 'Help me ground this draft flow. Here is what I let you see.',
          `## /procedure/procedure.md\n\n${s.procedure}`,
          `## /flow/flow.md\n\n${s.draft}`,
          ...systemNotes.map((n, i) => `## ${n.path}\n\n${s[`note${i}`]}`),
          `## Other files you can read\n\n${s.files}`,
        ].join('\n\n') }];
      },
    });
    if (!payload) return { ok: false, why: 'Cancelled. Nothing was sent.' };
    for (const p of parts) learn(p.text, sent[p.id]);
    procedureSent = sent.procedure;
    flowSent = { [INDEX]: sent.draft };
    flowLines.set('', '');
    letInLines(scrub(flowIndex(flow, grounding)), sent.draft);
    systemNotes.forEach((n, i) => (n.library ? previewed : notesSeen).set(n.path, sent[`note${i}`]));
    const first = ledger.admit(payload, 'start', 'What the assistant starts from');
    started = true;
    return turn(first);
  }

  return session;
}
