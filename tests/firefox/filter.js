/* global browser */
// The real-time privacy filter in real Firefox: the script registered to run before a page is built, the page
// covered until it has been read, placeholders and made-up details, and Power Loader still reading the real page.
import { config, test, assert, equal, until, go, state } from './harness.js';
import { pageTextOf, saveSettings } from '../../lib/core.js';

const ID = 'powerloader-privacy-filter';
const NI = 'QQ 12 34 56 C';

async function read(tab) {
  const [r] = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const phone = document.querySelector('#c-phone');
      return {
        h1: document.querySelector('h1')?.textContent, title: document.title,
        cells: [...document.querySelectorAll('td')].map((td) => td.textContent).join('|'),
        phone: phone?.value, phoneShown: phone ? getComputedStyle(phone).color !== 'rgba(0, 0, 0, 0)' : null,
        filter: document.documentElement.getAttribute('data-powerloader-filter'),
        old: document.documentElement.hasAttribute('data-powerloader-test-old'),
      };
    },
  });
  return r.result;
}
const registered = async () => (await browser.scripting.getRegisteredContentScripts()).some((s) => s.id === ID);

export async function filter() {
  const was = (await state()).settings?.privacy;
  let tab;
  await test('Real-time filter: an open page is covered, and stays covered while the model can’t read it', async () => {
    // The model is on and its server is down: nothing can be read, so nothing is shown.
    await saveSettings({ privacy: { ...was, modelUrl: `${config.base}/model/` }, privacyFilter: { on: true } });
    await until(registered, 'the filter’s script is registered');
    tab = await go('client-1042.html');
    const page = await until(async () => { const p = await read(tab); return /^▒+ ▒+$/.test(p.h1) && p; }, 'the open page is covered');
    assert(!/Maria|Kowalska|QQ/.test(page.title + page.cells), 'No text of the page is shown');
    equal(page.phone, '07700 900123', 'A box on the form keeps its value');
    equal(page.phoneShown, false, 'and is covered');
    // Power Loader's own reading is of the page as its site wrote it.
    const { text } = await pageTextOf(tab.id);
    assert(text.includes('Maria Kowalska') && text.includes(NI), 'Power Loader reads the real page');
    assert(/^▒+ ▒+$/.test((await read(tab)).h1), 'and the page is still covered afterwards');
  });
  await test('Real-time filter: placeholders once read, from the first moment of a new page, then made-up details', async () => {
    await saveSettings({ privacy: { ...was, useModel: false } });
    await until(async () => (await read(tab)).cells.includes('[NI number 1]'), 'the page is shown with placeholders', 20000);
    // Marked first: tabs.reload can return before the reload starts, and the old page is already filtered.
    await browser.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.documentElement.setAttribute('data-powerloader-test-old', '') });
    await browser.tabs.reload(tab.id);
    const page = await until(async () => { const p = await read(tab).catch(() => null); return p && !p.old && p.cells.includes('[NI number 1]') && p; }, 'a page loaded afresh is filtered by the registered script', 20000);
    assert(!page.cells.includes(NI), 'The NI number isn’t on the page');
    equal(page.phone, '07700 900123', 'The form still holds the real phone number');
    equal(page.phoneShown, false, 'covered, because it is personal data');
    await saveSettings({ privacyFilter: { on: true, show: 'fake' } });
    const made = await until(async () => { const p = await read(tab); return /QQ \d\d \d\d \d\d [A-D]/.test(p.cells) && p; }, 'made-up details', 20000);
    assert(!made.cells.includes(NI) && !made.cells.includes('[NI number'), 'A made-up NI number in the same shape');
  });
  await test('Real-time filter: turned off, pages are as their site wrote them and the script is gone', async () => {
    await saveSettings({ privacyFilter: { on: false }, privacy: was });
    const page = await until(async () => { const p = await read(tab); return p.filter === 'off' && p; }, 'the page is uncovered');
    equal(page.h1, 'Maria Kowalska', 'The name is back');
    assert(page.cells.includes(NI), 'The NI number is back');
    equal(page.phoneShown, true, 'The form box is uncovered');
    await until(async () => !(await registered()), 'the filter’s script is unregistered');
  });
}
