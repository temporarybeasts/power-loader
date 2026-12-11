// Visualise's model (docs/plans/visualise.md): a procedure and a flow as graphs, a case's path through its flow
// kept without values, and the paths counted on the graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../../extension/lib/extract.js';
import '../../extension/lib/locators.js';
import { draftFromProcedure, flattenSteps } from '../../extension/lib/procedures.js';
import { newCase, setManual } from '../../extension/lib/case.js';
import { stepStatus } from '../../extension/lib/journey.js';
import { OTHER, caseAnswers, flowGraph, flowItems, pathCounts, pathOf, pathOfFlow, procedureGraph, stepItems } from '../../extension/lib/visualise.js';

const root = new URL('../../', import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const ARREARS = readJson('demo/library/procedures/northshire-handbook/arrears-recovery.json');
const fields = readJson('demo/library/fields.json').fields;
const arrears = () => draftFromProcedure(ARREARS, { fields }).flow;
const out = (g, id) => g.edges.filter((e) => e.source === id);
const into = (g, id) => g.edges.filter((e) => e.target === id);

test('a procedure: every step a node, numbered in order, answers as edges in their words, rejoining after', () => {
  const g = procedureGraph(ARREARS);
  const flat = flattenSteps(ARREARS);
  assert.deepEqual(g.nodes.filter((x) => x.n).map((x) => [x.id, x.n]), flat.map(({ step }, i) => [step.id, i + 1]));
  assert.ok(g.nodes.filter((x) => x.n).every((x) => x.text === flat[x.n - 1].step.text), 'the whole text, never cut');
  assert.deepEqual(out(g, 'r5').map((e) => [e.label, e.target]), [['No', 'r6'], ['Yes', 'r7']]);
  assert.equal(g.nodes.find((x) => x.id === 'r21').type, 'decision');
  // Every route's last step goes on to the note after the decisions; nothing is left hanging.
  assert.deepEqual(into(g, 'r34').map((e) => e.source).sort(), ['r13', 'r18e', 'r22', 'r24e', 'r28', 'r32', 'r33', 'r6', 'r9'].sort());
  const ids = new Set(g.nodes.map((x) => x.id));
  assert.ok(g.edges.every((e) => ids.has(e.source) && ids.has(e.target)));
  assert.ok(g.nodes.every((x) => x.id === 'start' || into(g, x.id).length), 'every node is reached');
  assert.ok(g.nodes.every((x) => x.id === 'end' || out(g, x.id).length), 'every node leads on');
  assert.deepEqual(procedureGraph({ steps: [] }).edges.map((e) => [e.source, e.target]), [['start', 'end']]);
});

test('a flow: pages in order, a question for each decision’s field, its answers as edges, rejoining after', () => {
  const flow = arrears();
  const g = flowGraph(flowItems(flow), flow.fields);
  const qs = g.nodes.filter((x) => x.type === 'question');
  assert.equal(qs.length, 8, 'one question for each of the 8 decisions');
  const q5 = qs[0];
  assert.match(q5.name, /arrears more than two months/);
  assert.deepEqual(out(g, q5.id).map((e) => [e.label, e.target]), [['No', 'p-r6'], ['Yes', 'p-r7']]);
  assert.ok(qs.every((q) => !out(g, q.id).some((e) => e.label === 'Otherwise')), 'a decision’s answers cover all its options');
  assert.deepEqual(into(g, 'p-r35').map((e) => e.source).sort(), ['p-r13', 'p-r18e', 'p-r22', 'p-r24e', 'p-r28', 'p-r32', 'p-r33', 'p-r6', 'p-r9'].sort());
  assert.deepEqual(g.nodes.filter((x) => x.type === 'page').map((x) => x.id), flow.pages.map((p) => p.id));
});

test('a condition that doesn’t cover every case has an Otherwise edge past its pages', () => {
  const items = [
    { id: 'a', role: 'guide', name: 'A' },
    { id: 'b', role: 'input', name: 'B', when: { field: 'nino', is: 'present' } },
    { id: 'c', role: 'guide', name: 'C', when: [{ field: 'kind', is: 'equals', value: 'x' }] },
    { id: 'd', role: 'output', name: 'D' },
  ];
  const g = flowGraph(items, { nino: { label: 'NI number' }, kind: { label: 'Kind', options: ['x', 'y'] } });
  const [q1, q2] = g.nodes.filter((x) => x.type === 'question').map((x) => x.id);
  assert.deepEqual(out(g, q1).map((e) => [e.label, e.target]), [['Has a NI number', 'b'], ['Otherwise', q2]]);
  assert.deepEqual(out(g, q2).map((e) => [e.label, e.target]), [['x', 'c'], ['Otherwise', 'd']]);
  assert.deepEqual(into(g, q2).map((e) => e.source), ['b', q1]);
});

// A case's library, as compileFlow() gives it, but only what the path needs: steps and fields.
const lib = {
  commit: 'flow-1', forms: {}, fields: { kind: { label: 'Kind', type: 'choice', options: ['Rent', 'Council tax'] }, note: { label: 'Note', type: 'text' }, nino: { label: 'NI number', type: 'text' } },
  steps: [
    { id: 's1', role: 'guide', name: 'Open the case' },
    { id: 's2', role: 'guide', name: 'Rent', when: { field: 'kind', is: 'equals', value: 'Rent' } },
    { id: 's3', role: 'guide', name: 'Council tax', when: { field: 'kind', is: 'equals', value: 'Council tax' }, notVisited: true },
    { id: 's4', role: 'guide', name: 'NI', when: { field: 'nino', is: 'present' } },
    { id: 's5', role: 'email', name: 'Tell them' },
  ],
};
const caseWith = (values, done, extra = {}) => {
  const c = newCase(lib, [], { noForms: true, ref: 'CASE-123' });
  for (const [k, v] of Object.entries(values)) setManual(c, k, v);
  c.library.flow = { id: 'f-1', name: 'Arrears', fromLibrary: { commit: 'abc', path: 'flows/arrears.json' } };
  c.steps = Object.fromEntries(done.map((id) => [id, { done: true, at: '2026-12-11T10:00:00Z' }]));
  return Object.assign(c, extra);
};

test('a case’s path keeps how each step went and its answers from the options, and nothing the case holds', () => {
  const c = caseWith({ kind: 'Council tax', nino: 'QQ123456C', note: 'Mrs Example said …' }, ['s1', 's3', 's4', 's5'], { byHand: ['s3'] });
  const path = pathOf(c, lib, (s) => stepStatus(c, s, lib), { grounding: false });
  assert.deepEqual(path, {
    schema: 'powerloader-path/1', flow: 'f-1', libraryPath: 'flows/arrears.json', grounding: false,
    answers: [{ field: 'kind', value: 'Council tax' }, { field: 'nino', present: true }],
    steps: [{ id: 's1', how: 'done' }, { id: 's2', how: 'notNeeded' }, { id: 's3', how: 'byHand' }, { id: 's4', how: 'done' }, { id: 's5', how: 'done' }],
  });
  const text = JSON.stringify(path);
  for (const held of ['QQ123456C', 'Mrs Example', 'CASE-123', 'Arrears', c.id]) assert.ok(!text.includes(held), held);
  // An answer that isn't one of the options is kept as OTHER, never as typed.
  const odd = caseWith({ kind: 'Something Mr Example typed' }, ['s1']);
  assert.deepEqual(caseAnswers(odd, lib), [{ field: 'kind', value: OTHER }, { field: 'nino', present: false }]);
  assert.ok(pathOfFlow(path, { id: 'f-2', fromLibrary: { path: 'flows/arrears.json' } }) && pathOfFlow(path, { id: 'f-1' }) && !pathOfFlow(path, { id: 'f-3' }));
});

test('paths counted on the graph: each page, question and edge by the cases that went that way, by hand apart', () => {
  const g = flowGraph(stepItems(lib), lib.fields);
  const rent = caseWith({ kind: 'Rent' }, ['s1', 's2', 's5']);
  const tax = caseWith({ kind: 'Council tax', nino: 'QQ123456C' }, ['s1', 's3', 's4', 's5'], { byHand: ['s3'] });
  const paths = [rent, rent, tax].map((c) => pathOf(c, lib, (s) => stepStatus(c, s, lib)));
  const counts = pathCounts(g, paths);
  assert.equal(counts.cases, 3);
  const [qKind, qNino] = g.nodes.filter((x) => x.type === 'question').map((x) => x.id);
  assert.deepEqual([counts.nodes.s1, counts.nodes.s2, counts.nodes.s3, counts.nodes.s5], [{ cases: 3, byHand: 0 }, { cases: 2, byHand: 0 }, { cases: 1, byHand: 1 }, { cases: 3, byHand: 0 }]);
  assert.equal(counts.nodes[qKind].cases, 3);
  assert.equal(counts.nodes[qNino].cases, 3, 'every case passes the NI question, one way or the other');
  const edge = (s, t) => counts.edges[g.edges.find((e) => e.source === s && e.target === t).id];
  assert.equal(edge(qKind, 's2'), 2);
  assert.equal(edge(qKind, 's3'), 1);
  assert.equal(edge(qNino, 's4'), 1);
  assert.equal(edge(qNino, 's5'), 2, 'Otherwise: the cases with no NI number');
  assert.equal(edge('s5', 'end'), 3);
});
