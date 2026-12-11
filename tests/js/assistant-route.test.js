// Grounding one route with a case (docs/plans/per-case-grounding.md, step 3): the real aquarium bundle and a
// scripted model, on the demo's Rent arrears recovery grounded on its deepest route. The start and /flow/flow.md
// say the route and mark each page; pages made and tested before the conversation are locked, a page on another
// route isn't opened, the case's answer at a decision is asked for and put into the case, and a page that is the
// same as one made on another route starts from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../../extension/lib/assistant/session.js';
import { scriptedGateway } from '../tools/fake-gateway.mjs';
import { bundle, makeHost, PROMPT, draftOf, call, fieldWrite, pageWrite } from './helpers/assistant.js';
import { pageOf, routesOfFlow } from '../../extension/lib/flows.js';
import { addressFromSystem, flattenSteps, onRoute, routesOf, useSystemAddress } from '../../extension/lib/procedures.js';
import { canonical } from '../../extension/lib/hash.js';

globalThis.fetch = () => { throw new Error('globalThis.fetch was used, not the assistant’s fetch'); };
const ARREARS = JSON.parse(readFileSync(new URL('../../demo/library/procedures/northshire-handbook/arrears-recovery.json', import.meta.url), 'utf8'));
const CM = 'http://localhost:8787/demo/cm/';
const DEEPEST = 'r5=Yes>r8=Yes>r12=Yes>r17=Yes>r21=The claimant>r23=No>r26=No>r30=Yes';
const reads = new Map(flattenSteps(ARREARS).map(({ step }) => [step.id, step.reads || []]));

function made(flow, id) {
  const p = pageOf(flow, id);
  if (p.role === 'guide') { p.url = `${CM}case-1035.html`; return; }
  if (p.role !== 'input') return;
  const keys = p.procedure.flatMap((s) => reads.get(s));
  const profile = { id: `cm/${id}`, match: [`${CM}*`], fields: Object.fromEntries(keys.map((k) => [k, `#${k}`])) };
  p.draft = { kind: 'extract', profile, tested: { ok: true, fields: {}, leaks: [], snapshot: canonical(profile) } };
  for (const k of keys) flow.fields[k].bound = { page: id, label: `${k} label` };
}
function arrears(extra = []) {
  const flow = draftOf(ARREARS, { cm: CM });
  for (const id of [...routesOfFlow(flow).find((r) => r.key === DEEPEST).pages, ...extra]) made(flow, id);
  return flow;
}
const fieldOf = (flow, step) => Object.keys(flow.fields).find((k) => flow.fields[k].procedure === step);
const told = (gw, n) => JSON.stringify(gw.requests[n].body.messages.slice(-3));

test('a route to ground: said at the start, pages marked, locks on what earlier routes made, the case’s answer asked and put into the case', async () => {
  const flow = arrears();
  const [k5, k8, k12, k17] = ['r5', 'r8', 'r12', 'r17'].map((s) => fieldOf(flow, s));
  const locked = routesOfFlow(flow).find((r) => r.key === DEEPEST).pages.find((id) => pageOf(flow, id).role === 'input' && pageOf(flow, id).draft);
  const boundKey = Object.keys(flow.fields).find((k) => flow.fields[k].bound?.page === locked);
  const script = [
    { calls: [call('ask_user', { question: 'Does the client get Universal Credit?', decision: k17 })] },
    { calls: [call('make_template', { page: locked })] },
    { calls: [pageWrite(locked, { name: 'Something else' })] },
    { calls: [fieldWrite(boundKey, { bound: 'typed' })] },
    { calls: [call('open_page', { page: 'p-r24e', request: 'Open the application.' })] },
    { calls: [call('ask_user', { question: 'Again?', decision: k17 })] },
    { calls: [call('read_file', { file_path: '/flow/flow.md' })] },
    { text: 'Done for now.' },
  ];
  const gw = scriptedGateway(script);
  const host = makeHost({ api: 'openai-completions', gateway: gw.fetch, flow, systems: { cm: CM }, answers: [{ chosen: ['No'] }] });
  const caseValues = [];
  host.caseOpenNow = 'case-1';
  host.caseOpen = async () => host.caseOpenNow;
  host.setCaseValue = async (k, v) => { caseValues.push([k, v]); };
  const route = { caseId: 'case-1', answers: [[k5, 'Yes'], [k8, 'Yes'], [k12, 'Yes']].map(([field, value]) => ({ field, value })) };
  const session = createSession({ bundle, host, flowId: flow.id, systemPrompt: PROMPT, route });
  const r = await session.start();
  assert.equal(r.ok, true, r.error);
  // The start: the route in the case's answers, and every page marked.
  const start = host.previews.find((p) => p.purpose === 'assistant-start').parts.find((p) => p.id === 'draft').text;
  assert.match(start, /## The route you are grounding, with a case/);
  assert.match(start, new RegExp(`The case answered: [^\\n]*\\(${k5}\\): “Yes”`));
  assert.match(start, new RegExp(`- ${locked} [^\\n]* · grounded for an earlier route: locked`));
  assert.match(start, /- p-r18e [^\n]* · on this route if the case answers [^\n]*“No”/);
  assert.match(JSON.stringify(gw.requests[0].body), /along the route a case of mine takes/);
  // The decision: the person chose among its answers, the case has it, and the pages follow.
  assert.deepEqual(host.asked[0].options, flow.fields[k17].options);
  assert.deepEqual(caseValues, [[k17, 'No']]);
  assert.match(told(gw, 1), new RegExp(`The case answers “No” for \`${k17}\`, put into the case\\. Pages on this route not locked now: [^"]*\`p-r18e\``));
  // Locks: a template, a rename and an unbinding refused, the flow as it was.
  assert.match(told(gw, 2), new RegExp(`\`${locked}\` is made and tested for an earlier route, so it is locked`));
  assert.match(told(gw, 3), /locked: leave it as it is/);
  assert.match(told(gw, 4), new RegExp(`\`${boundKey}\` is bound on \`${locked}\`[^"]*locked`));
  assert.equal(canonical(pageOf(host.flowNow, locked)), canonical(pageOf(flow, locked)));
  assert.deepEqual(host.flowNow.fields[boundKey], flow.fields[boundKey]);
  // Another route's page isn't opened, and a decision is answered once.
  assert.match(told(gw, 5), /`p-r24e` is on another route/);
  assert.match(told(gw, 6), /has answered `[^`]+` already: \\"No\\"/);
  assert.match(told(gw, 7), /p-r24e [^\\]* · another route, not grounded/);
  assert.match(told(gw, 7), /p-r18e [^\\]* · on this route/);
  assert.equal(host.asked.length, 1, 'the person was asked once');
});

test('visits given only their system’s address aren’t locked, and those on the case’s route are confirmed as it is answered', async () => {
  const flow = draftOf(ARREARS, { cm: CM });
  for (const sy of ARREARS.systems) useSystemAddress(flow, sy.id, `http://localhost:8787/demo/${sy.id}/`);
  const waiting = flow.pages.filter((p) => addressFromSystem(p)).map((p) => p.id);
  assert.ok(waiting.length > 3);
  const [k5, k8, k12, k17] = ['r5', 'r8', 'r12', 'r17'].map((st) => fieldOf(flow, st));
  const gw = scriptedGateway([{ calls: [call('ask_user', { question: 'Universal Credit?', decision: k17 })] }, { calls: [call('read_file', { file_path: '/flow/flow.md' })] }, { text: 'Done.' }]);
  const host = makeHost({ api: 'openai-completions', gateway: gw.fetch, flow, systems: { cm: CM }, answers: [{ chosen: ['No'] }] });
  host.caseOpen = async () => 'case-1';
  host.setCaseValue = async () => {};
  const route = { caseId: 'case-1', answers: [[k5, 'Yes'], [k8, 'Yes'], [k12, 'Yes']].map(([field, value]) => ({ field, value })) };
  assert.equal((await createSession({ bundle, host, flowId: flow.id, systemPrompt: PROMPT, route }).start()).ok, true);
  const start = host.previews.find((x) => x.purpose === 'assistant-start').parts.find((x) => x.id === 'draft').text;
  assert.ok(!/· grounded for an earlier route: locked/.test(start), 'no visit is locked by its system’s address alone');
  // The route as answered: trunk and the pages under Yes, Yes, Yes, No. A page needing a later answer, or another one, waits.
  const path = routesOf(ARREARS, flow).find((r) => r.length === 4 && r[3].answer === 'No' && r[3].step === 'r17');
  const decisions = new Set(routesOf(ARREARS, flow).flat().map((x) => x.field));
  const on = new Set(flow.pages.filter((p) => onRoute(p, path, decisions)).map((p) => p.id));
  const still = host.flowNow.pages.filter((p) => addressFromSystem(p)).map((p) => p.id);
  assert.deepEqual(still, waiting.filter((id) => !on.has(id)));
  assert.ok(still.length < waiting.length, 'some were confirmed');
});

test('without a route, no decision to ask; with no case for it, a case being open still stops the assistant', async () => {
  const flow = arrears();
  const k17 = fieldOf(flow, 'r17');
  const gw = scriptedGateway([{ calls: [call('ask_user', { question: 'UC?', decision: k17 })] }, { text: 'OK' }]);
  const host = makeHost({ gateway: gw.fetch, flow, systems: { cm: CM } });
  assert.equal((await createSession({ bundle, host, flowId: flow.id, systemPrompt: PROMPT }).start()).ok, true);
  assert.match(told(gw, 1), /decision/i, 'refused: not a parameter without a route');
  assert.ok(!host.previews[0].parts.find((p) => p.id === 'draft').text.includes('The route you are grounding'));
  const gw2 = scriptedGateway([{ calls: [call('read_file', { file_path: '/flow/flow.md' })] }, { text: 'OK' }]);
  const other = makeHost({ gateway: gw2.fetch, flow, systems: { cm: CM } });
  other.caseOpen = async () => 'case-2';
  assert.equal((await createSession({ bundle, host: other, flowId: flow.id, systemPrompt: PROMPT, route: { caseId: 'case-1', answers: [] } }).start()).ok, true);
  assert.match(told(gw2, 1), /A case is open/);
});

test('a page that is the same as one made on another route starts from it, which stays locked', async () => {
  // p-r18e (no Universal Credit) is made; this case takes the route with Universal Credit paid to the claimant.
  const flow = arrears(['p-r18e']);
  const answers = { r5: 'Yes', r8: 'Yes', r12: 'Yes', r17: 'Yes', r21: 'The claimant', r23: 'Yes' };
  const route = { caseId: null, answers: Object.entries(answers).map(([s, value]) => ({ field: fieldOf(flow, s), value })) };
  const tab = { url: `${CM}case-1006.html`, title: 'Case 1006', text: 'Discretionary housing payment\nReference DHP-12345' };
  const gw = scriptedGateway([{ calls: [call('open_page', { page: 'p-r24e', request: 'Open the application you just sent.' })] }, { text: 'OK' }]);
  const host = makeHost({ gateway: gw.fetch, flow, tab, systems: { cm: CM }, answers: [{ address: CM }] });
  assert.equal((await createSession({ bundle, host, flowId: flow.id, systemPrompt: PROMPT, route }).start()).ok, true);
  assert.match(told(gw, 1), /`p-r24e` is the same page as `p-r18e`, made and tested on another route: start from it\. Make `p-r24e` with make_template with the same values, if this page shows them: \{\\"dhpRef\\":\\"dhpRef label\\"\}\. `p-r18e` stays as it is\./);
});

test('the route eval’s harness, against a scripted model: a decision asked and put into the case, nothing locked changed', async () => {
  const { runRouteEval } = await import('../tools/assistant-eval.mjs');
  const flow = arrears();
  const k26 = fieldOf(flow, 'r26');
  const gw = scriptedGateway([
    { calls: [call('ask_user', { question: 'Has an alternative payment arrangement been requested?', decision: k26 })] },
    { calls: [call('make_template', { page: 'p-r2' })] },
    { text: 'Done.' },
  ]);
  const r = await runRouteEval({ m: { api: 'openai-completions', baseUrl: 'https://ai.example.test/v1', model: 'test-model' }, key: 'k', fetchFn: gw.fetch, turns: 0 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.decisions, [`${k26}=Yes`]);
  assert.deepEqual(r.decisionsWanted, [`${k26}=Yes`]);
  assert.deepEqual([r.lockedChanged, r.otherRouteChanged], [[], []]);
  assert.match(r.refused.join('\n'), /p-r2` is made and tested for an earlier route, so it is locked/);
});
