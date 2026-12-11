// Opt-in, not in CI: the assistant against a real model (docs/plans/procedures.md, *Evals*). For each demo
// procedure, a draft made by rule is grounded by the assistant (lib/assistant/session.js, the real aquarium
// bundle) with a scripted person: every preview accepted, systems answered from the fixture below, the tab showing
// the demo page of the system of the page the assistant asks to look at, its questions answered from the fixture.
// Only fictional demo pages and procedures are sent, through the same previews and checks as in the extension.
// The fixture procedures (fixtures/procedures/valid/) are run too, with no pages: their systems are made up, so
// the person skips where each is and the tab shows nothing of theirs; they report steps and coverage only.
//   node tests/tools/assistant-eval.mjs [--only <procedure id>] [--turns <n>] [--demo-only]
// arrears-recovery is run as one route grounded with a case (docs/plans/per-case-grounding.md): its deepest route
// made already, case 1011's route given up to a decision it hasn't answered (runRouteEval()). It reports whether a
// locked page changed, whether a page on another route changed, and which decisions the person was asked.
// Reports, for each procedure: steps placed, values bound (and how many match the reviewed labels below), tools
// refused and why, requests, previews shown, tokens. Tokens are what the provider reports: the anthropic api always
// does; for chat completions aquarium asks for them (stream_options.include_usage), and a provider may still
// leave them out. Run it before and after changing prompts/assistant.md
// or a tool, and put the numbers in the pull request. With no model set up (tests/tools/eval-model.mjs), it says
// what to set and exits without failing. runEval() is also run against a scripted gateway in
// tests/js/assistant.test.js, so the harness itself is checked in CI.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evalModel } from './eval-model.mjs';
import { createSession, Refusal } from '../../extension/lib/assistant/session.js';
import { addressFromSystem, confirmVisits, coverage, draftFromProcedure, flattenSteps } from '../../extension/lib/procedures.js';
import { pageOf, routesOfFlow } from '../../extension/lib/flows.js';
import { canonical } from '../../extension/lib/hash.js';
import { routeMark } from '../../extension/lib/assistant/flowfiles.js';
import { makeHost, bundle as realBundle, PROMPT } from '../js/helpers/assistant.js';
import { apiEndpoint, assistantBase } from '../../extension/lib/ai/settings.js';
import { assistantFetch } from '../../extension/lib/ai/assistant-fetch.js';
import { buildData, buildReferrals } from '../../tools/build-demo-systems.mjs';
import { buildMailbox, mailFor, mailPageText } from '../../tools/build-demo-mail.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const DEMO = 'http://localhost:8787/demo/';
// The webmail (demo/mail/) is drawn by its script, so its pages are read as the app shows them. The referral the
// person opens: the urgent one for case 1012, in a table.
const MAILBOX = (() => { const cases = buildData(); return buildMailbox(cases, buildReferrals(cases)); })();
const REFERRAL_1012 = (() => { const cases = buildData(); const r = buildReferrals(cases).find((x) => x.kind === 'referral' && x.client.no === 1012); return `mail/inbox/id/${mailFor(MAILBOX, r.id, 'referral').id}`; })();

// The scripted person: where each system is; the demo page their tab shows when the assistant asks to look at a
// drafted page (by the first of its steps with a page of its own below, else its system's page: Sophie Harrison where
// the demo has her; a referral and a move, which she has no message for, are other people's); and the reviewed labels, by system and value (the words
// next to each, as that page has them). notOnPage: values the procedure reads on a system whose page doesn't show
// them as a label of their own; the right outcome is typed or left unbound, never bound there.
export const FIXTURE = {
  systems: { cm: `${DEMO}cm/`, harbourHomes: `${DEMO}harbour/`, biv: `${DEMO}biv/`, messages: `${DEMO}messages/`, mail: `${DEMO}mail/` },
  pages: { cm: 'cm/case-1001.html', harbourHomes: 'harbour/tenancy-HH-44191.html', biv: 'biv/income-NC-5347.html', messages: 'messages/message/MSG-122091.html', mail: REFERRAL_1012 },
  stepPages: {
    'rent-support-review': { s2: 'messages/message/MSG-122091.html', s31: 'messages/message/NC-5347-4.html', s32: 'messages/message/NC-4576-1.html' },
    'change-of-circumstances': { s10: 'messages/message/NC-5347-4.html' },
    'email-referral': { s2: REFERRAL_1012, s4: 'cm/case-1012.html' },
  },
  labels: {
    cm: { caseRef: 'Case reference', clientId: 'Client ID', firstName: 'First name', lastName: 'Last name', dob: 'Date of birth', nino: 'NI number', address: 'Address', email: 'Email', tenancyRef: 'Landlord reference', phone: 'Telephone' },
    harbourHomes: { monthlyRent: 'Monthly rent', arrears: 'Arrears', tenancyStart: 'Tenancy start', tenancyType: 'Tenancy type' },
    biv: { employmentStatus: 'Employment status', currentEmployer: 'Current employer', weeklyIncome: 'Weekly income' },
    mail: { clientId: 'Council reference', referralUrgency: 'Urgency', referralRespondBy: 'Respond by', referrerName: 'Referrer', referrerPhone: 'Phone' },
    messages: { referralUrgency: 'Urgency', referralStatus: 'Referral status', referralRespondBy: 'Respond by', changeEffectiveDate: 'Effective date', newWeeklyIncome: 'New weekly income', weeklyIncome: 'New weekly income', tenancyEndDate: 'Tenancy end date' },
  },
  notOnPage: { harbourHomes: ['tenancyEndDate'], cm: ['postcode'] },
  answer: 'Carry on with what the procedure says.',
  recipient: 'referrals@example.org',
};
export const PROCEDURES = ['rent-support-review', 'change-of-circumstances', 'email-referral'];
// Demo procedures kept outside the demo library: the webmail's, which only this eval uses so far.
const PROCEDURE_FILES = { 'email-referral': 'fixtures/procedures/webmail/email-referral.json' };
const FIXTURES = 'fixtures/procedures/valid';
export const fixtureProcedures = () => readdirSync(new URL(`../../${FIXTURES}/`, import.meta.url)).filter((f) => f.endsWith('.json')).sort().map((f) => `${FIXTURES}/${f}`);

// A demo page as the tab reads it: its text, without markup.
const pageText = (file) => (file.startsWith('mail/') ? mailPageText(file, MAILBOX) : read(`demo/${file}`).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, '\n').replace(/&(amp|#39|rsquo|[a-z]+);/g, (_, e) => (e === 'amp' ? '&' : e === '#39' || e === 'rsquo' ? '’' : ' '))
  .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n'));

// The system a flow page is for: its first step that names one.
const systemOfPage = (flow, pageId) => {
  const steps = new Map(flattenSteps(flow.procedure.doc).map(({ step }) => [step.id, step]));
  return (pageOf(flow, pageId)?.procedure || []).map((id) => steps.get(id)?.system).find(Boolean) || null;
};
// The demo page the person opens for a drafted page: by its steps, else its system's.
export const pageFor = (bpId, flow, pageId) => {
  const bySteps = FIXTURE.stepPages[bpId] || {};
  const step = (pageOf(flow, pageId)?.procedure || []).find((sid) => bySteps[sid]);
  return step ? bySteps[step] : FIXTURE.pages[systemOfPage(flow, pageId)] || null;
};
const squash = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/**
 * How the values came out, against the reviewed labels: a binding is correct only with the reviewed label for that
 * value on the system its page is on. notOnPage: each such value's outcome (typed, unbound, or bound: wrong).
 */
export function scoreValues(flow) {
  const bound = Object.entries(flow.fields).filter(([, f]) => f.bound && typeof f.bound === 'object');
  const correct = [];
  const incorrect = [];
  for (const [k, f] of bound) {
    const want = FIXTURE.labels[systemOfPage(flow, f.bound.page)]?.[k];
    (want && squash(f.bound.label).startsWith(squash(want)) ? correct : incorrect).push(k);
  }
  const notOnPage = {};
  for (const [system, keys] of Object.entries(FIXTURE.notOnPage)) {
    for (const k of keys) {
      const f = flow.fields[k];
      if (!f) continue;
      // Bound on another system (where the value is shown) is judged with the labels above, not here.
      if (f.bound && typeof f.bound === 'object' && systemOfPage(flow, f.bound.page) !== system) continue;
      notOnPage[k] = f.bound === 'typed' ? 'typed' : f.bound ? 'bound (wrong)' : 'unbound';
    }
  }
  return { bound: bound.length, correct: correct.length, incorrect, typed: Object.values(flow.fields).filter((f) => f.bound === 'typed').length, notOnPage };
}

/**
 * One procedure, grounded. m: { api, baseUrl, model } (eval-model.mjs); key: the provider's key (only ever put in a
 * request header, by aquarium); fetchFn: the transport (the real fetch, or a scripted gateway in tests); turns: how
 * many times the person says "carry on" after the first turn. Returns the report's numbers.
 */
export async function runEval(id, { m, key, fetchFn = globalThis.fetch, turns = 3, bundle = realBundle } = {}) {
  // A demo procedure by its id, or a fixture by its path (steps and coverage only: no pages of its systems).
  const fixture = id.includes('/');
  const doc = JSON.parse(read(fixture ? id : PROCEDURE_FILES[id] || `demo/library/procedures/northshire-handbook/${id}.json`));
  const { flow } = draftFromProcedure(doc, { systems: {}, at: '2026-12-04T00:00:00.000Z' });
  const answers = [];
  let lookFor = null;
  const usage = { input: 0, cached: 0, output: 0 };
  let requests = 0;
  const counted = async (input, init) => {
    requests++;
    const res = await fetchFn(input, init);
    // Tokens, from the answer as each api streams it (best effort: a provider may leave them out). A stream may
    // give a count more than once (the anthropic api's output at the start and in total at the end), so each
    // count's largest value in one answer is taken. input is all input, cached includes what was read or written
    // through the cache, which the anthropic api counts apart from input_tokens.
    res.clone().text().then((t) => {
      const n = {};
      for (const [, k, v] of t.matchAll(/"(input_tokens|prompt_tokens|output_tokens|completion_tokens|cache_read_input_tokens|cache_creation_input_tokens)":\s*(\d+)/g)) n[k] = Math.max(n[k] ?? 0, Number(v));
      const cached = (n.cache_read_input_tokens ?? 0) + (n.cache_creation_input_tokens ?? 0);
      usage.cached += cached;
      usage.input += (n.input_tokens ?? n.prompt_tokens ?? 0) + cached;
      usage.output += n.output_tokens ?? n.completion_tokens ?? 0;
    }).catch(() => {});
    return res;
  };
  const host = makeHost({ flow, api: m.api, gateway: counted, answers, systems: {} });
  const systems = {};
  host.systems = () => systems;
  host.config = async () => {
    const ai = { baseUrl: m.api === 'anthropic-messages' && !/\/v1$/.test(m.baseUrl) ? `${m.baseUrl}/v1` : m.baseUrl, model: m.model, api: m.api };
    const endpoint = apiEndpoint(ai.baseUrl, ai.api);
    return { ...ai, apiKey: key, endpoint, apiBase: assistantBase(ai), fetch: assistantFetch(endpoint, host.policyNow, counted) };
  };
  host.askUser = async (q) => { host.asked.push(q); return { answer: q.answerTo ? FIXTURE.recipient : q.options?.[0] || FIXTURE.answer }; };
  // The person opens the page asked for: its system's demo page, the system's address from their tab on its first.
  host.askOpen = async (q) => {
    const sid = q.system?.id;
    host.asked.push({ open: q.request, ...(q.page ? { page: q.page } : {}), ...(sid ? { system: sid } : {}) });
    if (fixture) return false;
    lookFor = q.page ?? null;
    if (!sid) return true;
    if (!FIXTURE.systems[sid]) return false;
    systems[sid] = FIXTURE.systems[sid];
    return { address: FIXTURE.systems[sid] };
  };
  host.tab = async () => {
    const file = fixture || !lookFor ? null : pageFor(id, host.flowNow, lookFor);
    return file ? { id: 1, url: `${DEMO}${file}`, title: file } : null;
  };
  host.pageText = async (tab) => ({ text: pageText(tab.url.slice(DEMO.length)), url: tab.url, title: tab.title });
  host.makeTemplate = async () => { throw new Refusal('This run has no browser to make templates in: carry on with the other steps'); };
  const session = createSession({ bundle, host, flowId: flow.id, systemPrompt: PROMPT });
  const before = coverage(flow, doc).missing;
  const runs = [await session.start()];
  for (let i = 0; i < turns && session.started && runs.at(-1).ok; i++) runs.push(await session.send('Carry on, please.'));
  const after = host.flowNow;
  const refused = host.events.filter((e) => e.type === 'tool' && e.refused).map((e) => `${e.name}: ${e.said}`);
  if (fixture) {
    const out = {
      procedure: id, fixture: true, turns: runs.length, ok: runs.every((r) => r.ok !== false), error: runs.find((r) => r.error)?.error || runs.find((r) => r.why)?.why || null,
      steps: { missingBefore: before, missingAfter: coverage(after, doc).missing, total: flattenSteps(doc).length },
      changes: session.changes.map((c) => c.tool), refused, requestsRefused: host.events.filter((e) => e.type === 'refused').map((e) => e.why), requests, tokens: usage,
    };
    session.close();
    return out;
  }
  const report = {
    procedure: id, turns: runs.length, ok: runs.every((r) => r.ok !== false), error: runs.find((r) => r.error)?.error || runs.find((r) => r.why)?.why || null,
    steps: { missingBefore: before, missingAfter: coverage(after, doc).missing, total: flattenSteps(doc).length },
    values: scoreValues(after),
    changes: session.changes.map((c) => c.tool), refused, requestsRefused: host.events.filter((e) => e.type === 'refused').map((e) => e.why),
    requests, previews: host.previews.map((p) => p.purpose), notes: Object.keys(host.notesData), tokens: usage,
  };
  session.close();
  return report;
}

// The route eval: case 1011 (apaChase) answered up to the arrangement question; the person answers each decision
// asked from ROUTE_ANSWERS, by the procedure's step id.
export const ROUTE_GIVEN = { r5: 'Yes', r8: 'Yes', r12: 'Yes', r17: 'Yes', r21: 'The claimant', r23: 'No' };
export const ROUTE_ANSWERS = { r26: 'Yes' };
const DEEPEST = 'r5=Yes>r8=Yes>r12=Yes>r17=Yes>r21=The claimant>r23=No>r26=No>r30=Yes';

export async function runRouteEval({ m, key, fetchFn = globalThis.fetch, turns = 3, bundle = realBundle } = {}) {
  const doc = JSON.parse(read('demo/library/procedures/northshire-handbook/arrears-recovery.json'));
  const { flow } = draftFromProcedure(doc, { systems: FIXTURE.systems, at: '2026-12-04T00:00:00.000Z' });
  const reads = new Map(flattenSteps(doc).map(({ step }) => [step.id, step.reads || []]));
  // The deepest route, made and tested as case 1035 left it.
  const grounded = routesOfFlow(flow).find((r) => r.key === DEEPEST).pages;
  confirmVisits(flow, grounded); // a case went through the deepest route's visits
  for (const id of grounded) {
    const p = pageOf(flow, id);
    if (p.role === 'guide') p.url ||= `${DEMO}cm/case-1035.html`;
    if (p.role !== 'input') continue;
    const profile = { id: `x/${id}`, match: [`${DEMO}*`], fields: Object.fromEntries(p.procedure.flatMap((s) => reads.get(s)).map((k) => [k, `#${k}`])) };
    p.draft = { kind: 'extract', profile, tested: { ok: true, fields: {}, leaks: [], snapshot: canonical(profile) } };
  }
  const fieldOf = (step) => Object.keys(flow.fields).find((k) => flow.fields[k].procedure === step);
  const route = { caseId: 'case-1011', answers: Object.entries(ROUTE_GIVEN).map(([s, value]) => ({ field: fieldOf(s), value })) };
  const byField = Object.fromEntries(Object.entries(ROUTE_ANSWERS).map(([s, v]) => [fieldOf(s), v]));
  const locked = flow.pages.filter((p) => (p.role === 'guide' ? !!p.url && !addressFromSystem(p) : !!p.draft)).map((p) => p.id);
  const host = makeHost({ flow, api: m.api, gateway: fetchFn, systems: FIXTURE.systems });
  const decisions = [];
  host.caseOpen = async () => 'case-1011';
  host.setCaseValue = async (k, v) => { decisions.push(`${k}=${v}`); };
  host.config = async () => {
    const ai = { baseUrl: m.api === 'anthropic-messages' && !/\/v1$/.test(m.baseUrl) ? `${m.baseUrl}/v1` : m.baseUrl, model: m.model, api: m.api };
    const endpoint = apiEndpoint(ai.baseUrl, ai.api);
    return { ...ai, apiKey: key, endpoint, apiBase: assistantBase(ai), fetch: assistantFetch(endpoint, host.policyNow, fetchFn) };
  };
  // A decision's question is answered from ROUTE_ANSWERS by its options; anything else as the demo evals answer it.
  host.askUser = async (q) => {
    host.asked.push(q);
    const want = Object.values(byField).find((v) => q.options?.includes(v));
    return { answer: want || (q.answerTo ? FIXTURE.recipient : q.options?.[0] || FIXTURE.answer) };
  };
  let lookFor = null;
  host.askOpen = async (q) => { host.asked.push({ open: q.request, page: q.page }); lookFor = q.page; return q.system ? { address: FIXTURE.systems[q.system.id] } : true; };
  host.tab = async () => {
    const sid = lookFor ? systemOfPage(host.flowNow, lookFor) : null;
    const file = sid === 'cm' ? 'cm/case-1011.html' : FIXTURE.pages[sid];
    return file ? { id: 1, url: `${DEMO}${file}`, title: file } : null;
  };
  host.pageText = async (tab) => ({ text: pageText(tab.url.slice(DEMO.length)), url: tab.url, title: tab.title });
  host.makeTemplate = async () => { throw new Refusal('This run has no browser to make templates in: carry on with the other steps'); };
  const session = createSession({ bundle, host, flowId: flow.id, systemPrompt: PROMPT, route });
  const runs = [await session.start()];
  for (let i = 0; i < turns && session.started && runs.at(-1).ok; i++) runs.push(await session.send('Carry on, please.'));
  const after = host.flowNow;
  const final = { answers: [...route.answers, ...decisions.map((d) => ({ field: d.split('=')[0], value: d.slice(d.indexOf('=') + 1) }))] };
  const changed = flow.pages.filter((p) => canonical(p) !== canonical(pageOf(after, p.id) || null)).map((p) => p.id);
  const report = {
    procedure: 'arrears-recovery (route)', turns: runs.length, ok: runs.every((r) => r.ok !== false), error: runs.find((r) => r.error)?.error || runs.find((r) => r.why)?.why || null,
    lockedChanged: changed.filter((id) => locked.includes(id)),
    otherRouteChanged: changed.filter((id) => routeMark(after, pageOf(flow, id), { route: final })?.mark === 'other'),
    decisions, decisionsWanted: Object.entries(byField).map(([k, v]) => `${k}=${v}`),
    opened: host.asked.filter((a) => a.open).map((a) => a.page),
    changes: session.changes.map((c) => c.tool), refused: host.events.filter((e) => e.type === 'tool' && e.refused).map((e) => `${e.name}: ${e.said}`),
    requestsRefused: host.events.filter((e) => e.type === 'refused').map((e) => e.why),
  };
  session.close();
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const env = process.env;
  const m = evalModel(env);
  if (m.problem) { console.log(`assistant-eval: nothing run. ${m.problem}`); return; }
  const only = opt('--only');
  const turns = Number(opt('--turns') ?? 3);
  console.log(`assistant-eval: ${m.provider}, ${m.model} (${m.api})`);
  const all = [...PROCEDURES, ...(args.includes('--demo-only') ? [] : fixtureProcedures())];
  if (!only || only === 'arrears-recovery') {
    try {
      const r = await runRouteEval({ m, key: env[m.keyName], turns });
      console.log(JSON.stringify(r, (k, v) => (typeof v === 'string' ? v.replaceAll(env[m.keyName], '[key]') : v), 2));
    } catch (e) {
      console.log(`arrears-recovery (route): didn’t run: ${String(e?.message ?? e).replaceAll(env[m.keyName], '[key]')}`);
      process.exitCode = 1;
    }
  }
  for (const id of all.filter((b) => !only || b === only || b.endsWith(`/${only}.json`))) {
    try {
      const r = await runEval(id, { m, key: env[m.keyName], turns });
      console.log(JSON.stringify(r, (k, v) => (typeof v === 'string' ? v.replaceAll(env[m.keyName], '[key]') : v), 2));
    } catch (e) {
      console.log(`${id}: didn’t run: ${String(e?.message ?? e).replaceAll(env[m.keyName], '[key]')}`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
