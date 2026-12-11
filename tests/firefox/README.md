# Firefox stability suites

Use Node.js 24.19.0, pnpm 11.3.0 and a desktop Firefox executable:

```sh
pnpm install --frozen-lockfile
pnpm vendor
pnpm test
POWERLOADER_FIREFOX=/path/to/firefox pnpm test:firefox
```

If Firefox is on PATH, omit POWERLOADER_FIREFOX. CI runs it on every pull request against the latest ESR
and the latest release (`firefox` job in `.github/workflows/ci.yml`); it was last checked locally on
Firefox 161 and 153 ESR. Headless is the default;
set POWERLOADER_FIREFOX_HEADFUL=1 to show the browser. The runner requires localhost networking and
permission to start Firefox and child processes.

On a slow machine (a busy shared CI runner, say), give the suites more time:

- `POWERLOADER_TEST_TIME_SCALE=4` multiplies every time limit and wait by 4. That covers each Firefox phase,
  every wait for the sidebar or a page inside Firefox, the test AI requests' own timeouts, and the waits in
  `pnpm test` and `pnpm test:prototype`.
- `POWERLOADER_FIREFOX_PHASE_TIMEOUT=900` gives each Firefox phase that many seconds, whatever its usual
  limit (180 s, 20 minutes with the model, 240 s for the organisation build) and the scale.

Both are read in `tests/tools/test-time.mjs`.

The full suite uses a temporary copy of the extension, a fresh Firefox profile, synthetic documents
and a local demo/gateway server. The production background, sidebar, injected agent, workers, CSP,
storage and network transport run together. Only the temporary manifest gets pre-granted loopback
origins and a test bootstrap; no production file or installed Firefox profile is changed.

## Coverage

- Library connection over real HTTP, verified files, rendered flows, keyboard sidebar navigation,
  starting a case from a library flow, clipping real tabs, conflict resolution and wrong-person removal.
- A step needed only for one answer (the housing support referral's email to the safeguarding lead, when the
  risk level is High): *If needed* until the value is set, *Not needed* for another, needed for High.
- Build: a two-page flow made on real pages (a form mapped from its labels, a value chosen on the page
  through the injected agent), tested, then Try it: a case of the flow clipped, filled and finished.
- Fill preview and cancellation, approval, actual target values and page side effects, no submission,
  modal focus wrapping/Escape, finishing a case, sanitised receipts and retained logs.
- Real AI redaction preview, cancellation and required-model blocking; observed outgoing HTTP proves
  that only the approved payload is sent, browser cookies are omitted, credentials stay on the
  configured endpoint, retries reuse identical bytes, and redirects are refused.
- The real-time privacy filter: its script registered and unregistered, an open page covered while the model
  can’t read it, placeholders and made-up details on a page loaded afresh, form values kept and covered,
  and Power Loader still reading the page as its site wrote it.
- Gateway timeouts, authentication failures, malformed/oversized responses, corrupt and denied
  library updates, and preservation of the last good library.
- Actual PDF worker and OCR: text, rotated pages, scanned PDFs, pictures, malformed/oversized files,
  unsupported types, protected PDFs with absent/wrong/correct passwords, page budgets, cancellation,
  stopping during OCR startup and restarting after cancellation.
- Two real browser restarts with injected durable teardown checkpoints, before archival and after
  archival. The original background recovers deletion exactly once. The first restart also interrupts
  a real library-file download and verifies the previous commit survives.
- Packaged Transformers import, model hash/unknown-file rejection, unavailable mirrors and actionable
  worker failure when WebGPU or model files are unavailable.

The encrypted PDF contains only synthetic text and the password `test-password`. The suite builds it
into its temporary extension with `tests/tools/make-document-fixtures.mjs` and it is never committed,
because antivirus flags encrypted PDFs. Its old PDF encryption is used solely as a compatibility fixture.

The ordinary `pnpm test` suite also covers concurrent storage writers, refused website senders,
extension-tab access, deletion failure/retry, PDF range limits, and privacy-worker cancellation,
late results and abort-listener cleanup without needing a GPU or Firefox.

## Privacy model on target hardware

```sh
POWERLOADER_FIREFOX=/path/to/firefox POWERLOADER_TEST_MODEL=1 pnpm test:firefox
```

This explicitly enables downloading the pinned privacy model (about 920 MB) from Hugging Face.
It requires WebGPU and allows 20 minutes per browser phase. It verifies the model's built-in scan,
synthetic name/address spans, and a worker restart loading verified cached files. Without this flag,
the suite never downloads the model or contacts an AI provider. Test gateways are local and free.

It runs headless like the rest of the suite: headless Firefox still uses the graphics card for WebGPU.
Firefox on Linux ships with WebGPU off (`dom.webgpu.enabled`), so on Linux the runner turns it on
for model runs; on Windows and macOS Firefox's default is used.

On Linux without a usable GPU, Mesa's software Vulkan driver (lavapipe, in the
`mesa-vulkan-drivers` package on Ubuntu and Fedora) runs the same check on the CPU:

```sh
VK_DRIVER_FILES=/usr/share/vulkan/icd.d/lvp_icd.x86_64.json POWERLOADER_TEST_MODEL=1 pnpm test:firefox
```

Use that to check the model and runtime work at all, not for load times or memory use, which only the
target laptops can give.

## Reports and limits

Each check prints PASS/FAIL. A failure or timeout makes the command exit nonzero. The machine-readable
report is `dist/test-results/firefox.json`. On failure, the runner prints the retained temporary
directory containing its isolated profile, extension copy and browser logs. Set
POWERLOADER_KEEP_TEST_PROFILE=1 to keep these after success too. Test profiles contain only synthetic data.

`pnpm test:firefox:smoke` retains the shorter module-import/OCR/PDF check.

## Organisation builds

```sh
POWERLOADER_FIREFOX=/path/to/esr/firefox pnpm test:firefox:org
```

Builds the `locked-down` sample policy file, pointed at a local server, with `tools/build-ext.mjs`'s own
manifest rewrite, and installs it as a normal add-on: an unsigned XPI in a fresh profile's extensions folder,
which an ESR or unbranded Firefox accepts with `xpinstall.signatures.required` off. Firefox release refuses it.
It checks that `build.hosts` are granted at install with nothing else grantable, that `connect-src` applies to
the background, a page and a worker, that Transformers.js, tesseract.js and pdf.js run under it, that managed
storage is ignored, that the library syncs by itself and is read with cookies, what `storage.session` holds,
and that a case open when Firefox closes is gone at the next start. With a tab on a site in `build.hosts` and one
outside it, it checks that no script runs in the tab outside, that fetch steps start only from a tab on
`build.hosts` and reach only that tab's own site, and that the site rules refuse to open an address outside
`build.hosts`. It reports two things Firefox doesn't stop, which Power Loader's own code does: a plain `fetch`
in the page to another site, and sending a tab to an address outside `build.hosts`. It writes one file outside its temporary
folder, `~/.mozilla/managed-storage/powerloader-orgtest@example.gov.uk.json`, and deletes it afterwards. The
report is `dist/test-results/firefox-org-build.json`. CI's `firefox (org-build)` job runs it (on ESR), and so
does `tools/ci-local.sh --only policy`.

The suite pre-grants loopback origins, so native installation and permission prompts still need manual
checks. Restart tests inject precise persisted failure checkpoints and restart Firefox; they do not
simulate an OS power failure or disk corruption. Keyboard/focus tests do not replace NVDA testing.
Real casework sites, display-scaling capture, production managed policy and the target hardware/GPU
matrix remain rollout checks.
