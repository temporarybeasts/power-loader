# Grounding a procedure one route at a time, a case at a time

**Status: In progress.** Agreed with the owner 2026-12-11: four decisions were settled first, and the five open
ones were answered (*Decided*, below). Steps 1 to 4 of the work are built (*Progress*). Written 2026-12-10.

Builds on `procedures.md` (procedures, drafting a flow from one, the ✦ Assistant grounding it),
`decision-steps.md` (a decision in a flow) and `assistant-file-tools.md` (the flow as files for the assistant).

## What was asked for

The owner, after trying procedures from their own organisation:

> "There are too many branches in the process to ground all in one go. I think we need to figure out a good way
> to get the agent to work well with procedures that cannot fully be grounded. A caseworker needs to build a flow
> from a procedure that could potentially trace only one route through it. But then have the option to come back
> later with a new case and the same flow and procedure and ground it further with that case. … we must still
> ensure that actually running a flow is strictly deterministic and the agent is meant for observing a case
> through a procedure to build that deterministic flow, with a way to build it out per case."

The first part of that request, nesting 10 deep, shipped in 1.5.1 (#35).

## Settled

1. **Running a case never calls the AI.** A run follows the flow's pages and conditions and nothing else.
2. **At a route that isn't grounded yet, the caseworker chooses**: carry on alone, with the procedure's own words
   for that branch, or ground the route with this case so the next case of the same type has it.
3. **The model may learn which answer the case took at each decision**: the procedure's answer words ("Yes",
   "The claimant"), nobody named. They reach the model through the preview, as `ask_user` answers do now.
4. **Grounding with a later case must not break an earlier route**: pages that are made and tested are locked
   for the assistant.

## The demo it is built against

*Rent arrears recovery* (`demo/library/procedures/northshire-handbook/arrears-recovery.json`, from the
intranet's `arrears-recovery.html`). It has 3 systems and 8 decisions nested 8 deep, so it has 9 routes. Some
pages only some cases have: a notice of seeking possession, a Universal Credit award, and a case note of the
client's consent. The discretionary housing payment form is on two routes. Every route has at least two demo
cases (`recoveryCases()` in `tools/build-demo-systems.mjs`):

| Route | Decisions it answers | Cases (first two) |
|---|---|---|
| advice | arrears ≤ 2 months | 1003, 1004 |
| noNotice | > 2 months, no notice | 1008, 1012 |
| noHearing | notice, no hearing | 1010, 1015 |
| dhpNoUc | hearing, no Universal Credit | 1001, 1017 |
| managed | UC paid to Harbour Homes | 1002, 1018 |
| dhpWorking | UC paid to the claimant, in work | 1006, 1019 |
| apaChase | not working, arrangement asked for | 1011, 1026 |
| apaRequest | not asked for, the client agreed | 1035, 1043 |
| askConsent | not asked for, not agreed | 1045, 1055 |

## Words

- A **route** is one answer at each decision a case meets, from the start to the end: a list of
  `{ field, value }`, the decisions' choice fields and their answers. The flow's pages already say which
  routes they are on: a page drafted under n decisions has those n conditions as its `step.when`.
- A page is **on a route** when its conditions all hold for that route's answers. A page with no conditions
  (the trunk) is on every route.
- A page is **grounded** when it needs nothing more from the systems:
  - a page to clip or fill that is made and tested (`draft.tested.ok`, current);
  - a page to go through that has its address, or whose step is only words;
  - an email, from the draft.
- A route is **grounded** when every page on it is grounded.

Routes and grounding are worked out from the pages each time, as `coverage()` works out where each step is.
Nothing new is stored for that, so a flow file needs no new format. Only the date each route was grounded is kept
(decision C).

## A flow that is partly grounded

Today every page that isn't made is an error (`unbound`, `empty`, `untested` in `validateFlow()`), so a flow
grounded on one route shows a problem for every page of the other eight. With this design:

- A page that is **drafted and not made**, and **not on any grounded route**, isn't a problem. It is marked
  **Not visited yet**: flagged quietly, never shouted. It isn't counted in the problems or the warnings, and it
  doesn't turn the pill red (decision A).
- A page that has been made and is now wrong (`changed`, `broken`, `leaks`) is still a problem, wherever it is.
- The flow builder gains **Routes: 3 of 9 grounded**, folded. Each route is listed by the question that sets
  it apart and its answer, in the procedure's words ("Has the court listed a hearing date? **No**"), with
  *✓ Grounded 11 Dec* or *Not visited yet*. Each page not visited yet has that pill in the page lists, and the
  checks end with one quiet line counting them. With nothing else to fix, the checks' pill reads *✓ Ready for 6
  of 9 routes*, in grey.
- A route whose own pages are only emails is grounded once the pages before it are, because an email needs
  nothing from the systems. In the demo, grounding the deepest route grounds 6 of the 9 routes.
- A route stays **visited** once grounded, through its date. A page on it that breaks later (a template removed,
  a page changed) is a problem, never quietly not visited yet.
- A field that only pages not visited yet read or fill isn't warned about as unused.
- Export works as it does now. A library flow that is partly grounded must still open in 1.5.1 and older,
  which don't know about routes. Not checked yet: how they run a page with no template. Step 1 of the work
  checks it.

## Running a case: carry on alone, or ground

A case runs as it does today as long as its pages are grounded. When the next needed page is **not grounded**,
the Case tab says plainly that **Power Loader has no automation for this case from here yet**, and why: this
case went a way the flow hasn't been shown. It doesn't send the caseworker to a page it can't open. It shows
that stretch of the route, which runs from the decision to where the route rejoins the trunk, or to the end
(decision E).

- **The procedure's words**, step by step, whole, as the procedure has them (never trimmed).
- **The values that stretch would clip**, as boxes to type in. They are the flow's fields already, so later
  pages use them: an email on that route, a form on the trunk. This needs nothing new: a field nobody clips is
  typed in the case today.
- The route's emails, filled from the case and from what was typed: they are drafted from the procedure, so
  they work without grounding.
- Two buttons, with grounding first, because that is what makes the next case like this one easier:
  - **Ground this route with this case**: open Build on this flow with the assistant, starting at this
    decision, with this case's answers so far. When it has finished, the caseworker comes back to the case at
    the same step, which is now grounded.
  - **Carry on alone**: mark the stretch done and go on to where the route rejoins the trunk (in the demo, *Write
    the outcome* and *Mark as done*). This case is finished by hand. Nothing is sent anywhere.

Neither button calls the model by itself: the assistant starts only when the person presses Send in Build, as
it does today.

**A flow with nothing grounded yet** is the same case, one step earlier: the stretch starts at the first page.
The Case tab offers the same two buttons for the whole procedure: ground with this case, or work it by hand from
the procedure's words as a checklist. A flow is never refused for being partly grounded, because a case that
only meets grounded pages runs as it does today.

**Whose flow is changed** (decision D). Grounding changes the flow, so for a library flow, **Ground this route**
first makes the caseworker their own copy (*Your flows*), and the case goes on with that copy. They send it to
the library's maintainer as they would any flow. A flow that is already their own is updated in place.

## Grounding with a case

A grounding session is given **a route to ground**: the answers this case has given so far, and the decision it
starts from. Today a session starts from the whole draft. What changes:

- **The first message says the route**: "This case answered: More than two months' rent: Yes; Notice served:
  Yes; … Ground the pages from *Has an alternative payment arrangement been requested?* onwards." Only answer
  words, so the preview shows nothing personal, and the person sees it before it is sent.
- **The model asks for the answers it needs as it goes.** When it reaches a decision on the route, it asks the
  person (`ask_user`), and the answer is put into the case, as the person would put it there. The model never
  works an answer out from a page.
- **The flow files show the route.** `/flow/pages` marks each page *on this route*, *grounded*, or *another
  route, not grounded*. The model works only on pages that are on this route and not grounded.
- **Locked pages.** `open_page`, `make_template`, `move_step`, `merge_pages`, `split_page` and `set_condition`
  refuse a page that is made and tested, saying it is grounded for an earlier route. A page that is wrong now
  (`changed`, `broken`) isn't locked: fixing it doesn't break a route that works.
- **The pages it opens are this case's.** The tab is on the case's own records, as when the caseworker works
  it. What the model reads of them goes through the privacy model and the ledger exactly as today. The case's
  clipped values are never sent.
- **The first build is the same thing.** Making a flow from a procedure starts with a case in mind, and grounds
  that case's route. A procedure without decisions has one route, so for it nothing changes.

## A page on two routes

Conditions on a page must **all** hold, so a page can't be on two routes that differ at a decision. In the demo,
the discretionary housing payment form is reached under *no Universal Credit* and under *paid to the claimant,
in work*. Drafting already makes two pages for it (r18a…, r24a…). Decision B: the conditions stay as they are,
and a page that matches one already made on another route **starts from that page**. The assistant offers the
made page's template for the new one, the person checks it on this case's page, and it is tested there. If the
test fails, the assistant fixes the new page only. The made page stays locked.

## The drive (proving it)

A new scenario for `pnpm drive:assistant`, *arrears-recovery*, real AI with a model playing the caseworker:

1. **Build with case A** (1035, *apaRequest*, the deepest route). Check: every page on A's route is made and
   tested. The flow builder lists no problem, and shows *Routes: 1 of 9 grounded*.
2. **Run case B** (1011, *apaChase*), with no AI. Check: the run stops at *Has an alternative payment
   arrangement been requested?* with **Carry on alone** and **Ground this route with this case**.
3. **Ground with case B.** Check: only *apaChase*'s pages are made, and no locked page changed (its file is the
   same, byte for byte).
4. **Run case C** (1001, *dhpNoUc*). It meets a route not grounded at the fourth decision. The caseworker
   chooses **Carry on alone**, types the values and gets to the end.
5. **Run A, B and C again**, with no AI. A and B finish with every value clipped and checked against the demo's
   data. C stops at the same place as before.

The driver already counts the assistant's requests. Steps 2, 4 and 5 must show none.

## Decided

The owner's answers, 2026-12-11:

- **A. Pages on a route nobody has grounded:** "Mark it as not visited yet. It's not a problem but should be
  flagged not shouted."
- **B. The same page on two routes:** "it should at least start from the previously grounded page and check it
  works for this case." So it is copied, not shared: two pages, no format change.
- **C. Keep the date a route was grounded:** yes (`flow.procedure.grounded: [{ route, on }]`). Never the case's
  reference or anything about the person.
- **D. Grounding a library flow:** "If the flow wasn't their own local copy already then yes they should get a
  local copy. If it's already a local copy then it should just be updated."
- **E. A case that meets steps not grounded:** "If the flow can be executed without grounding a new case then it
  should be offered. If the flow has ungrounded steps then it should be obvious to the caseworker that they are
  now going to have to work with the assistant to continue this case (or do it manually) but either way there is
  no automation yet for this case. … we want them to continue to make future cases like this one easier."

## Progress

- **Step 1, built** (2026-12-11): `routesOf()`, `flowRoutes()`, `onRoute()` and `markGrounded()` in
  `lib/procedures.js`; `pageGrounded()` and `routesOfFlow()` in `lib/flows.js`, where `validateFlow()` gives a
  page not visited yet the level `todo`. `updateFlow()` (`lib/core.js`) keeps the dates, and the assistant is
  told *not visited yet* for that level. Tests: `procedure-routes.test.js` and the last test of
  `procedures-sidebar.test.js`.
- **Step 2, built** (2026-12-11): `compileFlow()` keeps a page not visited yet as a step marked `notVisited`
  (a page to clip or fill not made yet becomes words to go through, with `types`: the values it would clip), and
  `validateSteps()` checks both keys. On the Case tab (`sidebar/steps.js`) the first such step says *No automation
  for this case from here yet*, with **✦ Ground this route with this case** first (Build, through
  `fixInBuild()`: a library flow is copied, a local one opened) and *Carry on alone*, kept in the case as
  `byHand` and logged; the route's steps are tagged *By hand* and keep a quiet line to ground it. A flow made from
  a procedure starts with no form made. A library flow takes its procedure back from the same library, same
  version only (`withProcedure()`); with another version, or in 1.5.1, steps not made are left out as before, and
  a library flow with no form made can't start in 1.5.1. Tests: `by-hand-sidebar.test.js` and the last test of
  `procedure-routes.test.js`.
- **Step 3, built** (2026-12-11): `createSession({ route })` (`lib/assistant/session.js`) takes the case's
  answers so far and its id. The start and `/flow/flow.md` say the route, and each page is marked *on this
  route*, *on this route if the case answers …*, *another route, not grounded*, or *grounded for an earlier route:
  locked* (`routeMark()` in `lib/assistant/flowfiles.js`). Pages made and tested (and visits with their address)
  when the conversation starts are locked: `open_page` and `make_template` refuse them, and any change to one, or
  to a field bound on one, is refused whole. `open_page` refuses a page on another route. `ask_user` with
  `decision` asks which answer the case takes, from the decision's own answers, puts it into the case
  (`host.setCaseValue`) and onto the route. A page the same as one made on another route (`twinOf()`) is opened
  with the made one's values to start from. The assistant runs while its own case is open, never another.
  Tests: `assistant-route.test.js`; the route eval is `runRouteEval()` in `tests/tools/assistant-eval.mjs`. Its
  first run (claude-sonnet-5-5, 4 turns): no locked page and no page on another route changed, the one decision
  missing was asked and put into the case. It opened the same page 7 times, as the demo evals do, since the eval
  has no browser to make templates in.
- **Step 4, built** (2026-12-11): **✦ Ground this route with this case** calls `fixInBuild(stepId, { ground: true
  })` (`sidebar/flows.js`), which makes the copy of a library flow or opens the local one, as before, and then
  `groundWith()` (`sidebar/assistant.js`): Build opens on the assistant's tab, which lists the case's answers at
  the decisions so far and offers *✦ Start the assistant*. Nothing is sent until then. The assistant is offered,
  and its conversation runs, while that case is open (never another); its answers at decisions go into the case.
  *← Back to the case* takes the changed flow (`useChangedFlow()`) and opens the step it came from. Test: the
  end of `by-hand-sidebar.test.js`.
- **Step 5, built** (2026-12-11): `pnpm drive:assistant arrears-recovery` (`runRoutes()` in
  `tests/tools/assistant-drive.mjs`, scenario `arrears-recovery.json`) passes as written. Its first passing run
  (claude-sonnet-5-5, 9.8 minutes):
  - Case 1035 was by hand from step 1, since no route was grounded yet. The assistant asked each of its eight
    decisions as the case's, and its route was grounded (6 of 9 routes then, since routes share pages).
  - Case 1011 followed that route to step 26, answered it the other way, and was by hand from p-r27. Its
    conversation made one template and grounded the route (7 of 9). It rewrote a system note the first
    conversation kept, which asks before it is kept.
  - Case 1001 (no Universal Credit) carried on alone, which was logged.
  - Run again with no AI, 1035 and 1011 met no step by hand and every page clipped all its values; 1001 is
    still by hand where its route isn't grounded.

  The drive found three gaps, fixed with it:
  - A decision not on a form had nowhere to be answered on the Case tab. A step waiting on one now asks it
    there, with its answers as buttons.
  - On a page two steps clip (a notice's date and its hearing date), the Case tab opened the first step for good
    (`stepForPage()` now takes, with a case, the first not done).
  - It also clipped with the first step's template (the page now takes the open step's).

  Fixed in `visualise.md` (2026-12-11): a system's address, once given, is set on every page drafted for that
  system with none (`useSystemAddress()`, and drafting with a known address). So pages to visit on routes no case
  took counted as made, and a route made only of such visits was recorded as grounded (in this run `r5=No`,
  `r5=Yes>r8=No`, `r5=Yes>r8=Yes>r12=No`). Such a page now keeps the address as `fromSystem` too, and isn't
  grounded until a grounding session's route goes through it, or the address is set on the page itself.

## Order of work

1. The words above in code: routes worked out from a flow's pages and a procedure (`lib/procedures.js`), with
   tests on the demo's draft. `validateFlow()` marks pages *Not visited yet* instead of problems, the flow
   builder shows the routes, and grounded dates are kept. Check how 1.5.1 runs a library flow that is partly
   grounded.
2. The Case tab's stretch for a route that isn't grounded: no automation from here, the procedure's words, with
   *Carry on alone* (no AI); and the screenshot.
3. The assistant: a route to ground, `/flow/pages` marks, locks on made and tested pages, `ask_user` answers put
   into the case, and starting a page from one made on another route. Offline evals (`pnpm eval:assistant`) for
   the locks and for staying on the route.
4. *Ground this route with this case*, from the Case tab to Build and back, making a local copy of a library
   flow first.
5. The drive scenario above, run until it passes as written.
