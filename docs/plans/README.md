# Plans

Every plan here starts with a status line in the same form. Reviewed 2026-11-26.

| Status | Means |
|---|---|
| In progress | Part is built; the rest is still intended. |
| Ready for development | Decided enough to build. Nothing is built. |
| Needs decisions | Can't be built until the owner has chosen or tried something. |
| Not started | A plan only, with things still to find out. |
| Done, Superseded | Built and released, or overtaken. These plans are deleted once reviewed: see below. |

## In progress

- [Visualise: a procedure, a flow and its grounding as a graph](visualise.md). Agreed 2026-12-11 and built on one branch: the Visualise tab in Build and on the Case tab, a procedure's steps, the paths cases took (no values), and the fix for visits counted as grounded by their system's address.
- [Grounding a procedure one route at a time, a case at a time](per-case-grounding.md). Agreed 2026-12-11, step 1 of 5 built (routes, and pages not visited yet); the demo's *Rent arrears recovery* procedure (8 decisions deep, 9 routes) is built for it (#37).
- [The site in four parts: home, set up, try it, customise](site-sections.md). Planned 2026-12-03 and being built; the films are re-recorded after it.
- [Accessibility: WCAG 2.2 AA as the floor, and better where it counts](accessibility.md). Phase 1 (focus, wrapping, errors, targets, forced colours, the sidebar shortcut, the demo pages and the site) is built and merged, not yet published. Phases 2 and 3 need five decisions.
- [Fetch steps: pages read in the background, nested under a step](fetch-steps.md). Phase 1, the background-reading switch and list requests are released (1.1.0). Phase 2 and background tabs are not started. Posting is turned down (see `search-steps.md`).
- [The film, made again for the new sidebar](film-remake.md). A draft is recorded with voice and waits for the owner to watch and listen. The lab it is made in is private for now.
- [The how-to film: work a case with a ready-made flow](howto-film.md). Built and recorded with voice (2 minutes 30 seconds; Power Loader 41 seconds, by hand 3 minutes 21 seconds); waits for the owner to watch and listen.
- [JSON clips: reading JSON responses as clips](json-clips.md). Phase 1 is released (1.1.0). Phases 2 and 3 are not started.
- [Procedures: starting a flow from a written procedure](procedures.md). Decided 2026-12-04, with a demo (`procedures-demo.html`). Built in phases 0 to 9 on one branch, as one pull request for the owner to review; not merged or released.

## Ready for development

- [A list of cases in, and text out](lists-and-text-output.md). The owner has confirmed it is attended and paste-only. Three smaller choices have a planned answer each.
- [Reading a screenshot as well as a page: review, then improve](reading-screenshots.md). Part 1 (the review) can start now. Part 2 follows from its results; four decisions are open.
- [Getting through a search page: can Power Loader submit a lookup form?](search-steps.md). Decided: Power Loader will not submit forms. Levels 0 to 2 are the plan and are not built.

## Needs decisions

- [A decision in a flow: the evidence on one page, and what to do next](decision-steps.md). A plan only. Its first step is a prototype in the UX lab for the owner to try; four decisions are open.

## Not started

- [Power Loader for Chrome and Edge](chrome-version.md). A plan only. It lists things about Chrome to check before it is ready to build.

## Open questions and unfinished ideas

[open-questions.md](open-questions.md) holds what the finished plans left unanswered or unbuilt, each with the plan it came from.

## Finished plans, no longer in this folder

Deleted on 2026-11-26 after review. Other plans and comments in the code still name them. To read one:

    git show 12c922a:docs/plans/<name>.md

All but the last are also in the public repository at the tag `v1.1.0`.

| Plan | File | Status when deleted |
|---|---|---|
| Case activity log | `case-activity-log.md` | Done. Released in 1.0.0. |
| Conflicts you can see and follow, and fetches you can watch and review | `conflicts-and-fetch-views.md` | Done. Released in 1.1.0. What is left is for the owner to try by hand. |
| Authoring flows without a library | `flow-authoring.md` | Done. Built in 0.9.0, released in 1.0.0. |
| Flows, steps, cases and templates: how the sidebar works a flow, and how a flow is built | `flow-steps-ux.md` | Done. Released in 1.1.0. The hand checks in step 10 were not done. |
| How it works: a page for security, compliance and data protection | `how-it-works-page.md` | Done. Released in 1.1.0 and kept up to date since. |
| Library page, local drafts and profile export | `library-and-profiles.md` | Done. Released in 1.0.0. Partly overtaken in 1.1.0: drafts made outside a flow are gone (`flow-steps-ux.md`). |
| Make a profile with a local model | `local-profile-assist.md` | Done. Released in 1.0.0. Since 1.1.0 nothing in the sidebar uses it. |
| Magic reader: reading documents, images and screen regions | `magic-reader.md` | Done. Released in 1.0.0. `reading-screenshots.md` plans its review and improvement. |
| Organisation builds: a policy file built into the extension | `org-policy-builds.md` | Done. Released in 1.1.0, with clearing a case left unused, a switch for each tool and capture on fixed-host builds. |
| Plan: rename to Power Loader, open-source it, CI/CD pipeline and homepage | `power-loader-open-source.md` | Done. The rename, the public repo, its CI and the site are in place; 1.0.0 and 1.1.0 are released. Private: this plan is never published. |
| Redact before sending to AI | `redact-before-ai.md` | Done. Released in 1.0.0. |
| First release plan and design-review response | `release-plan.md` | Done. 1.0.0 was released on 24 November 2026. |
| Remove the Python backend | `remove-python-backend.md` | Done. Completed 2026-10-19. |
| Site rules: an allow list and a deny list for every flow | `site-access-lists.md` | Done. Released in 1.1.0. A few deferred items remain. |
| Structure improvements | `structure-improvements.md` | Superseded. Items 1 and 2 were done on 2026-10-19. Items 3 to 5 were never started, and the code they describe has since been rewritten. |
| Demo systems: a homepage for each, and triaging the team inbox | `system-homepages-and-inbox-triage.md` | Done. Released in 1.1.0. Attachments were left for a later iteration. |
