import { config, test, assert, equal, until, settle, state, query, click, button, go, pageValue } from './harness.js';
import { saveSettings, getCase, updateCase } from '../../lib/core.js';
import { syncLibrary } from '../../lib/library-sync.js';

const DHP = 'start-flow-f-lib-discretionary-housing-payment';

export async function workflow() {
  await test('Connect a library through real HTTP and render its flows', async () => {
    // The first time it opens, the welcome shows over the sidebar; Set up goes through each step, the library's in it.
    (await until(() => query('welcome-start'), 'first run shows the welcome')).click();
    const stepNow = () => document.querySelector('[data-key^="welcome-step-"]');
    let step = await until(stepNow, 'a welcome step');
    while (!query('welcome-url')) {
      const was = step.dataset.key;
      query('welcome-next').click();
      step = await until(() => stepNow()?.dataset.key !== was && stepNow(), 'the next welcome step');
    }
    // Origins are pre-granted only in the temporary test extension. Native permission prompts
    // need trusted browser input and remain a manual check; no permissions API is mocked here.
    // The checks read a case's steps as text; Visualise (the default) has its own check below.
    await saveSettings({ library: { baseUrl: `${config.base}/demo/library/`, branch: 'main' }, stepsView: 'text' });
    const synced = await syncLibrary();
    assert(synced.ok, synced.error);
    // Connected, the step says so; the welcome closes and the sidebar is as it was.
    await until(() => query('welcome')?.textContent.includes('Connected'), 'the welcome says the library is connected');
    query('welcome-close').click();
    await until(() => !query('welcome'), 'the welcome closed');
    [...document.querySelectorAll('[role=tab]')].find((tab) => tab.textContent === 'Case').click();
    await until(() => query(DHP), 'library flows appear');
    assert((await state()).library.current === synced.commit, 'Verified library was persisted');
  });
  await test('Keyboard navigation follows the selected sidebar tab', async () => {
    const tabs = [...document.querySelectorAll('[role=tab]')];
    equal(tabs.map((tab) => tab.textContent), ['Case', 'Tools'], 'Sidebar tabs in Casework (Privacy and Settings are in the header)');
    tabs[0].focus();
    tabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await until(() => document.activeElement?.textContent === 'Tools', 'keyboard tab focus');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await until(() => query(DHP), 'return to Case');
  });
  await test('Start a case, clip real tabs, resolve conflicts and undo the wrong person', async () => {
    await go('client-1042.html');
    // Every case is a case of a flow. The library's flow is untested on this computer, so it asks first.
    // Pressed as from the keyboard: focus goes on to the next thing to do after each action, never to <body>.
    const press = (el) => { el.focus(); el.click(); };
    press(await until(() => query(DHP), 'start button'));
    press(button('Start case', await until(() => document.querySelector('[role=dialog]'), 'start confirmation')));
    const clipButton = await until(() => button('Clip this page'), 'case ready to clip');
    await until(() => document.activeElement === clipButton, 'focus on Clip this page after Start');
    for (const page of ['client-1042.html', 'rent-account-1042.html', 'employment-1042.html']) {
      await go(page);
      press(await until(() => button('Clip this page'), `clip action on ${page}`));
      await until(async () => (await getCase())?.clips.some((clip) => clip.url.endsWith(page)), `clip persisted: ${page}`);
      await until(() => document.activeElement?.matches('.step-body [data-main], .step-body .primary, [role=tabpanel]'), `focus on the next thing to do after clipping ${page}`);
    }
    const conflicts = await until(() => document.getElementById('conflicts'), 'source conflict');
    assert(conflicts.textContent.includes('Kowalska'), 'Conflict shows competing source values');
    while (document.getElementById('conflicts')) {
      const current = JSON.stringify((await getCase()).resolved);
      button('Use this', document.getElementById('conflicts')).click();
      await until(async () => JSON.stringify((await getCase()).resolved) !== current, 'conflict decision persisted');
      await settle(80);
    }
    await go('client-2077.html');
    (await until(() => button('Clip this page'), 'wrong-person clip')).click();
    const warning = await until(() => document.querySelector('.idwarn[role=alert]'), 'identity warning');
    button('Undo this clip', warning).click();
    const dialog = await until(() => document.querySelector('[role=dialog]'), 'remove dialog');
    assert(document.getElementById('app').inert, 'Dialog makes background inert');
    assert(dialog.contains(document.activeElement), 'Focus moves into dialog');
    button('Remove clip', dialog).click();
    await until(async () => (await getCase())?.clips.length === 3, 'wrong-person clip removed');
    assert(!(await getCase()).log.some((event) => event.url?.includes('2077')), 'Wrong-person page purged from activity log');
    // The pages are clipped: the open step's one main button goes on to the form, in the real tab.
    const next = await until(() => query('step-next'), 'Next, after the steps that clip');
    equal(document.querySelectorAll('[data-key="step-body"] .primary').length, 1, 'One main button in the open step');
    assert(/^Next: Discretionary housing payment/.test(next.textContent.trim()), `Next goes to the form: ${next.textContent}`);
    next.click();
    await until(async () => (await browser.tabs.query({})).some((t) => t.url === `${config.base}/demo/dhp.html` && t.status === 'complete'), 'Next opened the form');
  });
  await test('Fill preview leaves the target untouched; approval fills without submission', async () => {
    const tab = await go('dhp.html');
    await browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => {
      document.documentElement.dataset.testSubmissions = '0';
      document.addEventListener('submit', (event) => {
        event.preventDefault();
        document.documentElement.dataset.testSubmissions = String(Number(document.documentElement.dataset.testSubmissions) + 1);
      }, true);
    } });
    (await until(() => button('Fill this form'), 'fill action')).click();
    let dialog = await until(() => document.querySelector('[role=dialog]'), 'fill preview');
    equal(await pageValue(tab, '#d-last'), '', 'Preview did not change target');
    assert(dialog.textContent.includes('Left empty'), 'Preview describes missing values');
    button('Cancel', dialog).click();
    equal(await pageValue(tab, '#d-last'), '', 'Cancelled preview did not fill');
    button('Fill this form').click();
    dialog = await until(() => document.querySelector('[role=dialog]'), 'second fill preview');
    button(/^Fill \d+ boxes?$/, dialog).click();
    await until(async () => (await getCase())?.filled.dhp, 'fill receipt persisted');
    equal(await pageValue(tab, '#d-last'), 'Kowalska', 'Settled surname filled');
    equal(await pageValue(tab, '#d-reason'), '', 'Missing field left empty');
    const [check] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({ submissions: document.documentElement.dataset.testSubmissions, lookup: document.querySelector('#d-lookup').textContent }) });
    equal(check.result.submissions, '0', 'Power Loader never submitted');
    equal(check.result.lookup, 'Claimant found', 'Real page change handlers ran');
  });
  await test('Finishing traps focus, supports Escape and deletes case data', async () => {
    const opener = await until(() => button('Finish case'), 'finish button');
    opener.focus(); opener.click();
    let dialog = await until(() => document.querySelector('[role=dialog]'), 'finish dialog');
    const focusable = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled])')];
    focusable.at(-1).focus();
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    equal(document.activeElement, focusable[0], 'Tab wraps to first dialog control');
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    equal(document.activeElement, focusable.at(-1), 'Shift+Tab wraps to last dialog control');
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !document.querySelector('[role=dialog]'), 'Escape closes dialog');
    equal(document.activeElement.textContent, 'Finish case', 'Focus restored to opener');
    button('Finish case').click();
    dialog = await until(() => document.querySelector('[role=dialog]'), 'finish confirmation');
    assert(button('Finish and delete data', dialog).disabled, 'Deletion requires confirmation');
    dialog.querySelector('input[type=checkbox]').click();
    button('Finish and delete data', document.querySelector('[role=dialog]')).click();
    await until(async () => (await state()).case === null && (await state()).receipt?.outcome === 'finished', 'case deleted');
    const stored = await state();
    assert(!/Kowalska|07700|QQ123|client-1042/.test(JSON.stringify({ receipt: stored.receipt, logs: stored.processLog })), 'Receipts and retained logs contain no case values or real links');
  });
  await test('A step needed only for one answer: If needed until the risk level is set, not needed for Low, needed for High', async () => {
    // The housing support referral emails the safeguarding lead only when the risk level is High.
    await go('client-1042.html');
    (await until(() => query('start-flow-f-lib-housing-support-referral'), 'referral start button')).click();
    button('Start case', await until(() => document.querySelector('[role=dialog]'), 'start confirmation')).click();
    (await until(() => button('Clip this page'), 'case ready to clip')).click();
    await until(async () => (await getCase())?.clips.length === 1, 'client record clipped');
    // The step's own row: its name, and the tag beside it (not the open step's body, whose Next names it too).
    const row = () => [...document.querySelectorAll('[data-key="steps-rail"] .step-row')].find((r) => r.querySelector('.step-name')?.textContent.includes('Tell the safeguarding lead'));
    await until(() => /If needed/.test(row()?.textContent), 'If needed while the risk level isn’t set');
    // Visualise: the case's steps drawn on a canvas, here under the extension's own CSP; then the steps as text again.
    query('vw-case-tab-visualise').click();
    await until(() => document.querySelector('[data-key^="vis-canvas-case-"] canvas'), 'the case’s steps drawn as a graph');
    assert(document.querySelector('[data-key^="vis-node-case-"]'), 'a button for each step, for the keyboard');
    query('vw-case-tab-text').click();
    await until(() => row(), 'the steps as text again');
    const id = (await getCase()).id;
    await updateCase(id, (c) => { c.manual.riskLevel = 'Low'; });
    await until(() => /Not needed/.test(row().textContent), 'not needed for Low');
    await until(() => /^Next: Housing support referral/.test(query('step-next')?.textContent.trim()), 'Next passes over it');
    await updateCase(id, (c) => { c.manual.riskLevel = 'High'; });
    await until(() => !/Not needed|If needed/.test(row().textContent), 'needed for High');
    await until(() => /^Next: Tell the safeguarding lead/.test(query('step-next')?.textContent.trim()), 'Next goes to it');
    button('Finish case').click();
    const dialog = await until(() => document.querySelector('[role=dialog]'), 'finish confirmation');
    dialog.querySelector('input[type=checkbox]').click();
    button('Finish and delete data', document.querySelector('[role=dialog]')).click();
    await until(async () => (await state()).case === null, 'case deleted');
  });
}
