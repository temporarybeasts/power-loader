// Visualise in the sidebar (docs/plans/visualise.md): a flow in Build, with its grounding and the paths its cases
// took; a case's steps on the Case tab; a procedure's steps. Each with a switch to its steps as text. The graph
// is drawn by ui/visualise.js from lib/visualise.js. Nothing here may import sidebar.js or flows.js.
import { h, plural } from '../ui/dom.js';
import { Button, Paragraph } from '../ui/components.js';
import { tabList } from '../ui/tabs.js';
import { graphView } from '../ui/visualise.js';
import { saveSettings } from '../lib/ai/settings.js';
import { flowGraph, flowItems, pathCounts, pathOf, pathOfFlow, procedureGraph, stepItems } from '../lib/visualise.js';
import { ROLES, pageGrounded, routesOfFlow } from '../lib/flows.js';
import { flattenSteps } from '../lib/procedures.js';

// What is chosen on each graph, the route shown on a flow and which cases' paths: by flow id.
export const visUi = { selected: {}, route: {}, cases: {} };

// ------------------------------------------------------------------ Visualise, or the steps as text

/** Are steps shown as text here, rather than visualised? One choice for every place, kept in Settings. */
export const asText = (context) => context.data.settings?.stepsView === 'text';

/** The switch between Visualise and Steps as text. */
export function viewSwitch(context, key) {
  return tabList({
    id: `vw-${key}`, label: 'Show the steps as', className: 'seg vis-switch', selected: asText(context) ? 'text' : 'visualise',
    tabs: [{ key: 'visualise', label: 'Visualise' }, { key: 'text', label: 'Steps as text' }],
    onSelect: async (k) => {
      if ((k === 'text') === asText(context)) return;
      context.data.settings = { ...(context.data.settings || {}), stepsView: k };
      context.act.render();
      await saveSettings({ stepsView: k }).catch(() => {});
    },
  });
}

// ------------------------------------------------------------------ in Build: a flow

const day = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); };

// A route by the question that sets it apart and its answer, in the procedure's words.
function routeName(flow, r) {
  if (!r.path.length) return 'Every case';
  const words = new Map(flattenSteps(flow.procedure.doc).map(({ step }) => [step.id, step.text]));
  const last = r.path.at(-1);
  return `${words.get(last.step) || last.step} ${last.answer}`;
}

// The look of a graph with one or more paths on it: a route (as a path every page on it took), one case, or all.
function pathsLook(graph, paths, { many = false } = {}) {
  const counts = pathCounts(graph, paths);
  const most = Math.max(1, ...Object.values(counts.edges));
  const nodes = {};
  const edges = {};
  for (const x of graph.nodes) {
    const n = counts.nodes[x.id];
    if (!n.cases) nodes[x.id] = { away: true };
    else if (many && x.type === 'page') nodes[x.id] = { note: `${plural(n.cases, 'case')}${n.byHand ? `, ${n.byHand} by hand` : ''}` };
  }
  for (const e of graph.edges) {
    const n = counts.edges[e.id];
    edges[e.id] = n ? { route: true, width: many ? 1.5 + (5 * n) / most : 3, ...(many ? { note: String(n) } : {}) } : { away: true };
  }
  return { nodes, edges };
}

const merge = (a, b) => {
  const out = { nodes: { ...a.nodes }, edges: { ...a.edges } };
  for (const [k, v] of Object.entries(b.nodes || {})) out.nodes[k] = { ...(out.nodes[k] || {}), ...v };
  for (const [k, v] of Object.entries(b.edges || {})) out.edges[k] = { ...(out.edges[k] || {}), ...v };
  return out;
};

const STATE_WORDS = { grounded: 'Grounded', made: 'Made and tested', notVisited: 'Not visited yet', todo: 'Not made yet', warn: 'Has a warning', problem: 'Needs fixing' };

/**
 * A flow in Build as a graph: each page's state (grounded, not visited yet, needing fixing), a route of a flow made
 * from a procedure, and the paths cases took. openPage(id) opens a page in the Flow builder.
 */
// status: false draws the steps plain, for a flow only looked at (a library's): whether its pages are made and tested
// is about a copy on this computer, so it isn't shown.
export function flowVisual(context, flow, issues, { openPage, status = true }) {
  const { act } = context;
  const graph = flowGraph(flowItems(flow), flow.fields);
  const routes = routesOfFlow(flow);
  const proc = !!routes;
  const of = (level) => new Set(issues.filter((i) => i.level === level && i.pageId).map((i) => i.pageId));
  const [todo, errors, warns] = [of('todo'), of('error'), of('warn')];
  const stateOf = (p) => (todo.has(p.id) ? 'notVisited' : errors.has(p.id) ? 'problem' : warns.has(p.id) ? 'warn' : pageGrounded(flow, p) ? 'grounded' : 'todo');
  const states = Object.fromEntries(flow.pages.map((p) => [p.id, stateOf(p)]));
  let look = { nodes: status ? Object.fromEntries(Object.entries(states).map(([id, state]) => [id, { state }])) : {}, edges: {} };
  // A route chosen: its pages, and the way through the questions it answers.
  const route = proc && routes.length > 1 ? routes.find((r) => r.key === visUi.route[flow.id]) : null;
  if (route) look = merge(look, pathsLook(graph, [{ answers: route.path.map((x) => ({ field: x.field, value: x.answer })), steps: route.pages.map((id) => ({ id, how: 'done' })) }]));
  // Cases: every case's path kept on this computer for this flow, or one of them.
  const kept = (context.data.processLog || []).filter((l) => pathOfFlow(l.path, flow));
  const which = visUi.cases[flow.id] || '';
  const shown = which === 'all' ? kept : kept.filter((l) => l.case_id === which);
  if (shown.length) look = merge(look, pathsLook(graph, shown.map((l) => l.path), { many: which === 'all' }));
  const selected = graph.nodes.some((x) => x.id === visUi.selected[flow.id]) ? visUi.selected[flow.id] : null;
  const select = (id) => { visUi.selected[flow.id] = id; act.render(); };
  const grounded = proc ? routes.filter((r) => r.grounded).length : 0;
  return h('div', { class: 'stack', style: 'gap:8px', 'data-key': 'vis-flow' },
    proc && routes.length > 1 ? h('label', { class: 'field' }, `Routes: ${grounded} of ${routes.length} grounded`,
      h('select', { 'data-key': 'vis-route', value: route?.key || '', onchange: (e) => { visUi.route[flow.id] = e.target.value || null; act.render(); } },
        h('option', { value: '' }, 'Show every route'),
        routes.map((r) => h('option', { value: r.key }, `${r.grounded ? '✓' : '○'} ${routeName(flow, r)}`)))) : null,
    kept.length ? h('label', { class: 'field' }, 'Cases that used it',
      h('select', { 'data-key': 'vis-cases', value: which, onchange: (e) => { visUi.cases[flow.id] = e.target.value; act.render(); } },
        h('option', { value: '' }, 'Don’t show cases'),
        h('option', { value: 'all' }, `All ${plural(kept.length, 'case')}`),
        [...kept].reverse().map((l) => h('option', { value: l.case_id }, `${day(l.ended)} · ${l.outcome}${l.path.grounding ? ' · grounded a route' : ''}${l.path.steps.some((s) => s.how === 'byHand') ? ' · by hand' : ''}`)))) : null,
    graphView({
      key: `flow-${flow.id}`, graph, look, selected, onSelect: select, label: `${flow.name || 'The flow'} as a graph`,
      describe: (x) => (status && x.type === 'page' ? STATE_WORDS[states[x.id]] || '' : ''),
      // What the colours mean: those the flow shows.
      legend: !status ? [] : [['grounded', proc ? 'Grounded' : 'Made'], ['notVisited', 'Not visited yet'], ['todo', 'Not made yet'], ['warn', 'Has a warning'], ['problem', 'Needs fixing']]
        .filter(([st]) => Object.values(states).includes(st)).map(([st, words]) => [`s-${st}`, words]),
    }),
    selected ? flowNodeCard(context, flow, graph, selected, status ? states : {}, { openPage }) : Paragraph({ muted: true }, 'Choose a step to see it whole.'));
}

function flowNodeCard(context, flow, graph, id, states, { openPage }) {
  const x = graph.nodes.find((n) => n.id === id);
  if (x.type === 'question') {
    const out = graph.edges.filter((e) => e.source === id);
    return h('section', { class: 'card stack', style: 'gap:4px', 'data-key': 'vis-detail' },
      h('b', {}, x.name),
      h('ul', { class: 'plain stack', style: 'gap:2px' }, out.map((e) => h('li', {}, h('b', {}, e.label), ' → ', nameOf(graph, e.target)))));
  }
  const p = flow.pages.find((q) => q.id === id);
  return h('section', { class: 'card stack', style: 'gap:6px', 'data-key': 'vis-detail' },
    h('div', { class: 'ctx-head' }, h('span', { class: 'pill' }, ROLES[p.role]), h('strong', {}, p.name), !states[id] ? null : h('span', { class: `pill ${states[id] === 'grounded' ? 'ok' : states[id] === 'problem' ? 'bad' : states[id] === 'warn' ? 'warn' : ''}`.trim() }, (flow.procedure && STATE_WORDS[states[id]]) || (states[id] === 'grounded' ? 'Made' : STATE_WORDS[states[id]]))),
    p.step?.text ? Paragraph({ style: 'white-space:pre-wrap' }, p.step.text) : null,
    openPage ? Button({ size: 's', 'data-key': 'vis-open-page', style: 'align-self:flex-start', onclick: () => openPage(id) }, 'Open in the Flow builder') : null);
}

const nameOf = (graph, id) => { const x = graph.nodes.find((n) => n.id === id); return x?.type === 'end' ? 'the end' : x?.type === 'question' ? x.name : x?.name || id; };

// ------------------------------------------------------------------ on the Case tab: a case's steps

/**
 * A case's steps as a graph: done, not needed, by hand, the open one, and the way the case has gone so far. The
 * open step's card goes under it, as it does in the list. status: { id: stepStatus() }.
 */
export function caseVisual(context, { steps, status, cur, body }) {
  const { ui, data, lib, act } = context;
  const c = data.case;
  const graph = flowGraph(stepItems(lib), lib.fields);
  const byHand = new Set(Array.isArray(c.byHand) ? c.byHand : []);
  const nodes = {};
  let hand = false;
  for (const s of steps) {
    const st = status[s.id];
    if (s.notVisited && byHand.has(s.id)) hand = true;
    nodes[s.id] = {
      state: st === 'done' ? (s.notVisited && hand ? 'byHand' : 'done') : st === 'skipped' ? 'notNeeded' : s.notVisited ? 'notVisited' : null,
      current: cur?.step.id === s.id,
    };
  }
  const so = pathsLook(graph, [pathOf(c, lib, (s) => status[s.id])]);
  const look = { nodes, edges: Object.fromEntries(Object.entries(so.edges).filter(([, v]) => v.route).map(([k]) => [k, { route: true, width: 3 }])) };
  const i = cur ? steps.indexOf(cur.step) : -1;
  return h('div', { class: 'stack', style: 'gap:8px', 'data-key': 'steps-visual' },
    graphView({
      key: `case-${c.id}`, graph, look, centre: cur?.step.id || null, label: 'This case’s steps as a graph',
      describe: (x) => ({ done: 'done', byHand: 'done by hand', notNeeded: 'not needed', notVisited: 'no automation yet' }[nodes[x.id]?.state] || (nodes[x.id] ? 'to do' : '')),
      onSelect: (id) => { if (!steps.some((s) => s.id === id)) return; ui.view.step = id; act.render(); if (steps.find((s) => s.id === id)?.role === 'input') void act.refresh?.(); },
      legend: caseLegend(nodes),
    }),
    cur ? h('section', { class: 'vis-step stack', style: 'gap:6px', 'aria-labelledby': 'vis-step-title', 'data-key': 'vis-step' },
      h('h4', { id: 'vis-step-title', style: 'margin:0' }, `${i + 1}. ${cur.step.name}`),
      body) : null);
}

// What the colours mean on the Case tab: only those the case's graph shows.
const CASE_KEYS = [['done', 's-done', 'Done'], ['current', 'current', 'Open'], ['byHand', 's-byHand', 'By hand'], ['notNeeded', 's-notNeeded', 'Not needed'], ['notVisited', 's-notVisited', 'No automation yet']];
function caseLegend(nodes) {
  const shown = new Set(Object.values(nodes).flatMap((n) => [n.state, n.current ? 'current' : null]));
  return CASE_KEYS.filter(([k]) => shown.has(k)).map(([, cls, words]) => [cls, words]);
}

// ------------------------------------------------------------------ a procedure

/** A procedure's steps as a graph; a step chosen shows its whole words under it. key names it in the page. */
export function procedureVisual(context, doc, key) {
  const graph = procedureGraph(doc);
  const id = visUi.selected[`proc-${key}`];
  const step = id ? flattenSteps(doc).find(({ step: st }) => st.id === id) : null;
  return h('div', { class: 'stack', style: 'gap:8px', 'data-key': `vis-proc-${key}` },
    graphView({ key: `proc-${key}`, graph, selected: step ? id : null, label: `${doc.name || 'The procedure'} as a graph`, onSelect: (x) => { visUi.selected[`proc-${key}`] = x; context.act.render(); } }));
}
