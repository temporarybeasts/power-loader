# Visualise: a procedure, a flow and its grounding as a graph you can move around

**Status: In progress.** Written 2026-12-11 with the owner. Steps 1 to 6 are done on one branch (*Progress*): the
arrears-recovery drive passed, two cases grounding their routes (7 of 9) and one carrying on alone.

Builds on `per-case-grounding.md` (routes, grounded pages, carry on alone) and `procedures.md`.

## What was asked for

> "I would like for us to be able to visualize a procedure and a flow and a flow that is being grounded with a
> procedure in a nice way. … we should be able to see the grounded nodes and the unvisited nodes clearly. … record
> when a case used the flow either whilst being grounded or not so that we can recall their paths through the flow
> either in aggregate or individually. ensure that no PII is stored. the visualisations should be scrollable &
> zoomable in all cases. … use a library … navigate the steps in a flow/process with the visualisation by clicking
> nodes."

## Settled

1. **One graph, three views.** The tab and its button are called **Visualise** (UK spelling), never "map". It's the same graph each time, with different things shown on it:
   - **Procedure**: its steps. Each decision is a diamond, its answers are edges named with the procedure's own
     words, and the branches join again where the procedure rejoins.
   - **Flow**: its pages, with a shape for each role (visit, clip, fill, email). A page with conditions sits under
     its decision.
   - **Grounding**: the flow view, with grounded pages solid and pages not visited yet dashed and grey. This case's
     route so far is highlighted, the decision it is waiting on is marked, and locked pages show 🔒. The legend
     doubles as a filter: *Routes: 3 of 9 grounded*.
2. **The library is Cytoscape.js with the dagre layout.** Both are copied into `extension/vendor/` by
   `tools/vendor.mjs`, like the other libraries there. Pan, pinch, wheel zoom, fit and node taps come built in, and
   it draws on a canvas, so it never builds HTML from strings. React Flow was ruled out: it needs React, and running
   it on Preact through `preact/compat` would mean a bundle step and a compat layer to keep working with every
   update. Mermaid was ruled out: about 3 MB, and it builds its output as HTML strings.
3. **In the sidebar, as a tab.** Build and the Case tab each get a **Visualise** tab, in the same way the assistant is a
   tab in Build. Places that now show a procedure's or flow's steps as a numbered list use the graph instead, with a
   **Steps as text** switch for the list, folded. The procedure's words are never cut short: a node shows the
   step's name, and choosing it shows the whole text.
4. **Clicking a node navigates.** In the Case tab it opens that step. In Build it opens the page. In a procedure it
   shows the step's text. Keyboard: the nodes can be reached in order with Tab, and Enter opens one, as in the text
   list.
5. **Every flow records its cases' paths**, made from a procedure or not. A flow without a procedure has one route,
   so its path is just which steps happened and how.
6. **The address fix is part of this work** (*open* in `per-case-grounding.md`): a page given its system's address
   by `useSystemAddress()` is not grounded until a case has gone through it. Otherwise the graph would show routes
   nobody took as grounded.

## A case's path

When a case ends, its kept log (`archiveLog()`, `lib/activity.js`) gains a `path`:

```json
{ "flow": "f-arrears-recovery@3", "route": "r5=Yes>r8=No", "grounding": false,
  "steps": [{ "id": "p-r2", "how": "done" }, { "id": "p-r9", "how": "byHand" }, { "id": "p-r11", "how": "skipped" }] }
```

- `route` uses only the decisions' own answer words. An answer that isn't one of the decision's answers is kept as
  `other`, so text someone typed never gets in.
- `how` is one of `done`, `byHand`, `skipped` or `notNeeded`. `grounding` says the case grounded a route of the flow.
- Never kept: values, the case reference, the case's label, addresses, clips. The log already keeps `case_id`, a
  random id, along with when the case started and ended. The policy's coarse timestamps and retention apply as they
  do now, and removing a kept log removes its path.

Visualise shows paths two ways:
- **All cases**: each edge is as thick as the number of cases that took it. Each node shows how many cases reached
  it and how many carried on alone there.
- **One case**: pick it from the kept list (its random id and the day it ended) to highlight its path.

This reads only what is on this computer. Nothing new is sent or downloaded.

## The address fix

`useSystemAddress()` marks each page it gives an address as `addressFrom: 'system'`. `pageGrounded()` treats a page
to visit with that mark as not grounded. The mark is removed:

- when a grounding session's route goes through the page (the page is on the route the session ground);
- when the caseworker sets or confirms the page's address themselves.

Checked: `validateFlow()` ignores the key, and `importFlow()` keeps only the page keys it knows, so 1.5.1 and older
drop it and count the page grounded, as they did before.

## Progress

Built 2026-12-11, on the branch `visualise`:

- **The address fix.** `useSystemAddress()` and drafting with a known address keep `fromSystem` on a page to visit
  (`lib/procedures.js`). `addressFromSystem()` says whether it still holds, and `pageGrounded()` doesn't count such a
  page. `confirmVisits()` drops the mark. A grounding session confirms the pages on its case's route as the route
  grows: with no case, only those under no decision (`confirmRoute()` in `lib/assistant/session.js`). The flow builder
  marks such a page *Check its address*, with **It’s the right page**, on a route a case has taken (`guide-system`, a
  warning). Elsewhere it is not visited yet. The mark goes with the flow file (`pageExtras()`). Tests:
  `procedure-routes.test.js`, `assistant-route.test.js`.
- **The model**, in `lib/visualise.js`: `procedureGraph()`, and `flowGraph()` for a flow's pages or a case's steps.
  A page under a condition sits under a question node for its field, with an *Otherwise* edge unless the conditions
  cover every option. Then `caseAnswers()`, `pathOf()`, `pathOfFlow()` and `pathCounts()`. A case's path is kept with
  its log when it ends (`lib/teardown.js`), and `grounding` is set when the assistant starts grounding with the case.
  Tests: `visualise.test.js`, and the archive test in `storage.test.js`.
- **The libraries.** Cytoscape.js 3.35.0 and cytoscape-dagre 4.1.0, which bundles dagre, are in `tools/vendor.mjs`, with
  dagre's licence in `tools/licenses/` and both in `NOTICE`. The lint baseline has one new finding: lodash's
  `Function("return this")`, which never runs in an extension page.
- **The view**, in `ui/visualise.js`. It loads Cytoscape the first time it draws. Scroll moves around the graph and
  goes on to the page at the graph's edge. Ctrl and scroll, or a pinch, zooms. The tools are Fit, +, − and Taller.
  Beside the graph is a list of buttons, one for each node, for the keyboard and screen readers: focusing one marks
  its node. Text is 16px, as everywhere else. The first view is at a size you can read, from the start.
- **In the sidebar** (`sidebar/visualise.js`):
  - Build has a **Visualise** tab beside the Flow builder for every flow. A page's state is grounded, not visited
    yet, needing fixing, or a warning. For a flow from a procedure, *Routes: n of m grounded* chooses a route.
    *Cases that used it* shows all of them, as counts and edge widths, or one. A step chosen shows its words whole,
    with **Open in the Flow builder**.
  - The Case tab, a procedure's detail and a library flow's detail each have a *Visualise | Steps as text* switch.
    One choice covers every place, kept as `settings.stepsView`. Visualise is the default. On the Case tab the open
    step's card goes under the graph, and choosing a step on the graph opens it there.
  - Not changed: the New flow wizard's review of drafted steps (a dialog), and the flow builder's own list of steps,
    which is for editing them.
- Screenshots: Firefox, with `tools/preview/stub.js`, of Build (the whole graph, a route, every case, a step chosen),
  a procedure and the Case tab.

## Order of work

All of it goes in one branch and one PR, to save CI runs.

1. **The address fix**, with tests: in `procedure-routes.test.js`, the routes `r5=No`, `r5=Yes>r8=No` and
   `r5=Yes>r8=Yes>r12=No` are not grounded after the first case.
2. **The graph's model**, which is pure and has no Cytoscape in it: `lib/visualise.js` turns a procedure, a flow, the
   routes and a case into nodes and edges with their state. The paths: `pathOf()` when a case ends, and
   `pathCounts()` for all cases. Tests on the demo's arrears flow.
3. **Vendor** Cytoscape.js and cytoscape-dagre: `tools/vendor.mjs`, `SOURCES.tsv`, licences, and
   `pnpm check:vendor`.
4. **The Visualise tab** in Build and the Case tab, clicks that navigate, and the *Steps as text* switch, folded. It
   replaces the numbered lists in `sidebar/procedures.js`, `sidebar/steps.js` (the rail), `sidebar/start-flow.js`
   and `sidebar/flows.js`.
5. **Paths on the graph**: all cases, or one. Screenshot each view in the sidebar (Playwright, `tools/preview/stub.js`)
   before calling it done.
6. Re-run `pnpm drive:assistant arrears-recovery`. After the first case, routes whose only pages are system visits
   no case has gone through should no longer count as grounded, so fewer than the 6 it shows now. Routes whose own
   pages are only emails still count, as before.
