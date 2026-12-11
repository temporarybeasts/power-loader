// Routes through a flow made from a procedure, grounded a case at a time (docs/plans/per-case-grounding.md): each
// route worked out from the procedure's decisions and the pages' conditions, which are grounded, the date each was
// first grounded, and the pages on no route a case has taken: not visited yet, flagged and never a problem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { addressFromSystem, confirmVisits, draftFromProcedure, flattenSteps, markGrounded, routeKey, routesOf, useSystemAddress } from '../../extension/lib/procedures.js';
import { compileFlow, copyLibraryFlow, exportFlow, importFlow, libraryFlow, pageGrounded, pageOf, routesOfFlow, startable, validateFlow } from '../../extension/lib/flows.js';
import { validateSteps } from '../../extension/lib/journey.js';
import { canonical } from '../../extension/lib/hash.js';
import { buildData, recoveryCases, RECOVERY_ROUTES } from '../../tools/build-demo-systems.mjs';

const root = new URL('../../', import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const fields = readJson('demo/library/fields.json').fields;
const procedure = (name) => readJson(`demo/library/procedures/northshire-handbook/${name}.json`);
const ARREARS = procedure('arrears-recovery');
const draft = (doc) => { const { flow } = draftFromProcedure(doc, { fields }); flow.name = 'Arrears'; return flow; };
const byLevel = (issues, level) => issues.filter((i) => i.level === level);

// The deepest route, as the demo case 1035 takes it (recoveryCases' apaRequest).
const DEEPEST = 'r5=Yes>r8=Yes>r12=Yes>r17=Yes>r21=The claimant>r23=No>r26=No>r30=Yes';

// Ground a page as a case would: an address for a page to go through, a template made and tested for one to clip.
function ground(flow, id) {
  const p = pageOf(flow, id);
  if (p.role === 'guide') { p.url = `http://localhost:8787/demo/${id}.html`; return; }
  if (p.role !== 'input') return;
  const steps = new Map(flattenSteps(flow.procedure.doc).map(({ step }) => [step.id, step]));
  const reads = p.procedure.flatMap((s) => steps.get(s)?.reads || []);
  const profile = { id: `x-${id}`, match: ['http://localhost:8787/demo/*'], fields: Object.fromEntries(reads.map((k) => [k, `#${k}`])) };
  p.draft = { kind: 'extract', profile, tested: { ok: true, fields: {}, leaks: [], snapshot: canonical(profile) } };
}

test('a procedure’s routes: one per answer with no decision under it, nested decisions leading to one route each', () => {
  const routes = routesOf(ARREARS, draft(ARREARS));
  assert.equal(routes.length, RECOVERY_ROUTES.length, 'the demo’s nine routes');
  assert.ok(routes.some((r) => routeKey(r) === DEEPEST));
  assert.equal(Math.max(...routes.map((r) => r.length)), 8, 'eight decisions deep');
  assert.ok(routes.every((r) => r.every((x) => typeof x.field === 'string')), 'each decision has its choice field');
  // Decisions one after another: a route for each answer of each, every one from the trunk.
  const rsr = procedure('rent-support-review');
  const answers = flattenSteps(rsr).filter(({ step }) => step.kind === 'decide').reduce((n, { step }) => n + step.answers.length, 0);
  assert.equal(routesOf(rsr, draft(rsr)).length, answers);
  // No decision: one route, the whole procedure.
  assert.deepEqual(routesOf({ ...ARREARS, steps: ARREARS.steps.filter((s) => s.kind !== 'decide') }, draft(ARREARS)), [[]]);
});

test('a draft nobody has grounded: every page not made is not visited yet, and none is a problem', () => {
  const flow = draft(ARREARS);
  const issues = validateFlow(flow);
  assert.deepEqual(issues.filter((i) => ['unbound', 'guide-unbound'].includes(i.code) && i.level !== 'todo'), []);
  assert.ok(byLevel(issues, 'todo').length > 10);
  assert.ok(byLevel(issues, 'todo').every((i) => i.notVisited && i.pageId && /: not visited yet$/.test(i.text)));
  assert.deepEqual(byLevel(issues, 'error'), []);
  assert.ok(routesOfFlow(flow).every((r) => !r.grounded && !r.visited && r.on === null));
  // A flow made by hand has no routes, and its pages not made are problems as before.
  const hand = structuredClone(flow);
  delete hand.procedure;
  assert.equal(routesOfFlow(hand), null);
  assert.ok(byLevel(validateFlow(hand), 'error').some((i) => i.code === 'unbound'));
});

test('one route grounded: its pages are made, the others are not visited yet, and the date it was grounded is kept', () => {
  const flow = draft(ARREARS);
  const deepest = routesOfFlow(flow).find((r) => r.key === DEEPEST);
  for (const id of deepest.pages) ground(flow, id);
  const routes = routesOfFlow(flow);
  // With it, every route whose own pages are only emails is grounded too: an email needs nothing from the systems.
  const emailsOnly = (r) => r.pages.every((id) => deepest.pages.includes(id) || pageOf(flow, id).role === 'email');
  assert.deepEqual(routes.filter((r) => r.grounded).map((r) => r.key), routes.filter(emailsOnly).map((r) => r.key));
  assert.deepEqual(routes.filter((r) => r.grounded).map((r) => r.key), ['r5=No', 'r5=Yes>r8=No', 'r5=Yes>r8=Yes>r12=No', 'r5=Yes>r8=Yes>r12=Yes>r17=Yes>r21=Harbour Homes already (a managed payment)', DEEPEST, 'r5=Yes>r8=Yes>r12=Yes>r17=Yes>r21=The claimant>r23=No>r26=No>r30=No']);
  assert.ok(deepest.pages.every((id) => pageGrounded(flow, pageOf(flow, id))));
  // The pages only another route has are not visited yet; the trunk is on the grounded route, so it isn't.
  const issues = validateFlow(flow);
  assert.deepEqual(byLevel(issues, 'error'), []);
  const todo = new Set(byLevel(issues, 'todo').map((i) => i.pageId));
  assert.ok(todo.has('p-r18a') && todo.has('p-r10') === false && todo.has('p-r1') === false);
  assert.ok([...todo].every((id) => !deepest.pages.includes(id)));
  // The date it was first grounded, and nothing else about it.
  assert.equal(markGrounded(flow, routes, '2026-12-11'), true);
  assert.deepEqual(flow.procedure.grounded, routes.filter((r) => r.grounded).map((r) => ({ route: r.key, on: '2026-12-11' })));
  assert.equal(markGrounded(flow, routesOfFlow(flow), '2026-12-12'), false, 'the first date stays');
  assert.equal(routesOfFlow(flow).find((r) => r.key === DEEPEST).on, '2026-12-11');
  // A page on it broken later is a problem: the route was visited, so it isn't quietly not visited yet.
  delete pageOf(flow, 'p-r31').draft;
  const after = validateFlow(flow);
  assert.ok(byLevel(after, 'error').some((i) => i.code === 'unbound' && i.pageId === 'p-r31'));
  assert.equal(markGrounded(flow, routesOfFlow(flow), '2026-12-13'), false, 'every route keeps its date while it is broken');
  assert.ok(flow.procedure.grounded.some((g) => g.route === DEEPEST && g.on === '2026-12-11'));
});

test('a system’s address given to its pages to visit doesn’t ground them until a case goes through them', () => {
  const flow = draft(ARREARS);
  const visits = flow.pages.filter((p) => p.role === 'guide' && !p.url);
  for (const s of ARREARS.systems) useSystemAddress(flow, s.id, `http://localhost:8787/demo/${s.id}/`);
  const given = visits.filter((p) => pageOf(flow, p.id).url);
  assert.ok(given.length > 3, 'pages to visit on every route have their system’s address');
  assert.ok(given.every((p) => addressFromSystem(pageOf(flow, p.id)) && !pageGrounded(flow, pageOf(flow, p.id))));
  assert.deepEqual(routesOfFlow(flow).filter((r) => r.grounded).map((r) => r.key), [], 'no route is grounded by addresses alone');
  // The deepest route grounded with a case: its visits are confirmed, its pages to clip made. The others' stay as they were.
  const deepest = routesOfFlow(flow).find((r) => r.key === DEEPEST);
  const confirmed = confirmVisits(flow, deepest.pages);
  assert.ok(confirmed.length && confirmed.every((id) => deepest.pages.includes(id)));
  for (const id of deepest.pages) if (pageOf(flow, id).role === 'input') ground(flow, id);
  const routes = routesOfFlow(flow);
  const own = (r) => r.pages.filter((id) => !deepest.pages.includes(id)).map((id) => pageOf(flow, id));
  assert.deepEqual(routes.filter((r) => r.grounded).map((r) => r.key), routes.filter((r) => own(r).every((p) => p.role === 'email')).map((r) => r.key));
  const waiting = flow.pages.filter((p) => addressFromSystem(p));
  assert.ok(waiting.length && waiting.every((p) => !deepest.pages.includes(p.id)));
  assert.ok(byLevel(validateFlow(flow), 'todo').some((i) => i.pageId === waiting[0].id && i.code === 'guide-unbound'), 'quietly not visited yet');
  // On a route a case took, a visit still at its system's start is a warning to check it, never quiet.
  markGrounded(flow, routesOfFlow(flow), '2026-12-11');
  const trunk = pageOf(flow, confirmed[0]);
  trunk.fromSystem = trunk.url;
  assert.ok(byLevel(validateFlow(flow), 'warn').some((i) => i.pageId === trunk.id && i.code === 'guide-system'));
  confirmVisits(flow, [trunk.id]);
  // The mark goes with the flow file, and lapses when the page's address is set on the page itself.
  const back = importFlow(exportFlow(flow), { keepIds: true });
  assert.deepEqual(back.pages.filter((p) => addressFromSystem(p)).map((p) => p.id), waiting.map((p) => p.id));
  const one = pageOf(back, waiting[0].id);
  one.url = 'http://localhost:8787/demo/cm/arrears.html';
  assert.ok(!addressFromSystem(one) && pageGrounded(back, one));
});

test('every route of the demo procedure is taken by demo cases', () => {
  const routes = routesOf(ARREARS, draft(ARREARS)).map(routeKey);
  const cases = recoveryCases(buildData());
  assert.deepEqual(Object.keys(cases), RECOVERY_ROUTES);
  assert.equal(routes.length, RECOVERY_ROUTES.length);
  assert.ok(Object.values(cases).every((list) => list.length >= 2));
});

test('a flow grounded on one route runs the others by hand: its steps say so, from this computer or a library', () => {
  const flow = draft(ARREARS);
  for (const id of routesOfFlow(flow).find((r) => r.key === DEEPEST).pages) ground(flow, id);
  markGrounded(flow, routesOfFlow(flow), '2026-12-11');
  const stepsOf = (f) => compileFlow(f).files['steps.json'];
  const steps = stepsOf(flow);
  assert.deepEqual(validateSteps(steps, { ...fields, ...flow.fields }), [], 'a valid steps.json');
  const byId = Object.fromEntries(steps.steps.map((s) => [s.id, s]));
  // A page to clip on a route not visited is a step to do by hand, with the values it would clip to type.
  assert.equal(byId['p-r18e'].role, 'guide');
  assert.equal(byId['p-r18e'].notVisited, true);
  assert.deepEqual(byId['p-r18e'].types, ['dhpRef']);
  assert.ok(byId['p-r18a'].when.length, 'still only when its route is taken');
  // Grounded pages run as before.
  assert.equal(steps.steps.filter((s) => s.notVisited).length, Object.keys(byId).filter((id) => byId[id].notVisited).length);
  assert.ok(steps.steps.some((s) => s.role === 'input' && !s.notVisited));
  assert.equal(steps.steps.find((s) => s.role === 'input' && !s.notVisited).types, undefined);
  // It starts with no form made, and nothing not visited counts as unmade.
  assert.deepEqual([startable(flow).ok, startable(flow).unmade], [true, []]);
  // From a library: the flow file has only the procedure's id and version; the library gives the procedure back.
  const lib = { commit: 'c1', procedures: [{ id: ARREARS.id, version: ARREARS.version ?? '', doc: ARREARS }], flows: [{ path: 'flows/arrears.flow.json', doc: exportFlow(flow) }] };
  assert.equal(exportFlow(flow).procedure.doc, undefined);
  assert.deepEqual(exportFlow(flow).procedure.grounded, [...flow.procedure.grounded]);
  for (const f of [libraryFlow(lib, 'flows/arrears.flow.json'), copyLibraryFlow(lib, 'flows/arrears.flow.json')]) {
    assert.deepEqual(stepsOf(f).steps.map((s) => [s.id, s.role, !!s.notVisited]), steps.steps.map((s) => [s.id, s.role, !!s.notVisited]));
  }
  // Another version of the procedure in the library isn't used: the steps are as an older Power Loader has them.
  const other = { ...lib, procedures: [{ ...lib.procedures[0], version: 'other' }] };
  assert.equal(stepsOf(libraryFlow(other, 'flows/arrears.flow.json')).steps.some((s) => s.notVisited), false);
});
