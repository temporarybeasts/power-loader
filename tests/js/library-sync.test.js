import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { manifest } from './helpers/library.js';
import { indexLibrary } from '../../extension/lib/library.js';
import { contentCommit, fetchLibrary, gitlabBranchUrl, libraryHost, libraryUrl, pruneSets, syncFailureShown, syncLibrary, validateManifest } from '../../extension/lib/library-sync.js';
import { registerStorageWriter } from '../../extension/lib/storage.js';

const BASE = 'https://git.example.gov.uk/lib/-/raw/{ref}/';
const demo = (path) => readFileSync(new URL(`../../demo/library/${path}`, import.meta.url));
let state, requests, serve;
// A library server: files by commit; branch "main" resolves to the current commit's manifest.
function server({ files = {}, manifestOverride, redirectTo } = {}) {
  return async (url, init) => {
    requests.push({ url, init });
    const u = new URL(url);
    const m = /\/raw\/([^/]+)\/(.+)$/.exec(u.pathname);
    const [, ref, path] = m;
    if (redirectTo) return { ok: true, status: 200, url: redirectTo, arrayBuffer: async () => new ArrayBuffer(0) };
    let body;
    if (path === 'library.json') body = Buffer.from(JSON.stringify(manifestOverride || manifest));
    else if (ref !== manifest.commit) return { ok: false, status: 404, url };
    else body = files[path] ?? demo(path);
    return { ok: true, status: 200, url, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
}
// Most tests read the library as on a git host Power Loader has no API for: by the commit library.json names.
// GitLab's own are below.
const cfg = (extra = {}) => ({ baseUrl: BASE, branch: 'main', auth: 'none', host: 'files', ...extra });

beforeEach(() => { requests = []; });

test('library addresses require encrypted remote transport and cannot contain credentials', async () => {
  for (const baseUrl of ['http://library.example/lib/', 'https://user:secret@library.example/lib/', 'https://library.example/lib/?token=secret', 'file:///tmp/library/']) {
    await assert.rejects(fetchLibrary(cfg({ baseUrl }), { fetchFn: server() }), /HTTPS|credentials/);
    assert.equal(requests.length, 0);
  }
  assert.equal(libraryUrl('http://[::1]:8787/lib/', 'main', 'library.json'), 'http://[::1]:8787/lib/library.json');
  assert.throws(() => libraryUrl(BASE, 'main', 'https://elsewhere.example/file.json'), /origin/);
});

test('a sync fetches the manifest by branch, then every file from the commit it names', async () => {
  const set = await fetchLibrary(cfg(), { fetchFn: server() });
  assert.equal(set.commit, manifest.commit);
  assert.equal(Object.keys(set.files).length, manifest.files.length);
  assert.match(requests[0].url, /\/raw\/main\/library\.json$/);
  assert.ok(requests.slice(1).every((r) => r.url.includes(`/raw/${manifest.commit}/`)));
  assert.equal(requests[0].init.credentials, 'omit');
  assert.equal(requests[0].init.redirect, 'error');
});

test('a file with the wrong hash, or that fails validation, rejects the whole set', async () => {
  await assert.rejects(fetchLibrary(cfg(), { fetchFn: server({ files: { 'forms/hsr.json': Buffer.from('{"tampered":true}') } }) }), /forms\/hsr\.json doesn’t match the library manifest/);
  // A profile that is valid JSON with the right hash but clicks: validation rejects it.
  const bad = Buffer.from(JSON.stringify({ ...JSON.parse(demo('profiles/fill/dhp.json')), lists: [{ source: 'CaseData.x', rows: "page.locator('tr')", add: "page.locator('#go')", fields: [{ target: "row.locator('.a')", value: '.b' }] }] }));
  const { createHash } = await import('node:crypto');
  const m2 = { ...manifest, files: manifest.files.map((f) => (f.path === 'profiles/fill/dhp.json' ? { ...f, sha256: createHash('sha256').update(bad).digest('hex') } : f)) };
  await assert.rejects(fetchLibrary(cfg(), { fetchFn: server({ files: { 'profiles/fill/dhp.json': bad }, manifestOverride: m2 }) }), /failed validation: Fill profiles can’t click/);
});

test('policy can pin a commit, and the library may not redirect elsewhere', async () => {
  // On a git host, everything is read at the pinned commit, whatever library.json names.
  await assert.rejects(fetchLibrary(cfg({ pinCommit: 'abcdef0' }), { fetchFn: server() }), /HTTP 404/);
  assert.ok(requests.every((r) => r.url.includes('/raw/abcdef0/')));
  const pinned = await fetchLibrary(cfg({ pinCommit: manifest.commit }), { fetchFn: server() });
  assert.equal(pinned.commit, manifest.commit);
  assert.match(requests.at(-manifest.files.length - 1).url, new RegExp(`/raw/${manifest.commit}/library.json`));
  // On a web server, which serves only what it has, another commit is refused.
  await assert.rejects(fetchLibrary(cfg({ baseUrl: 'https://files.example.gov.uk/lib/', pinCommit: 'abcdef0' }), { fetchFn: webServer() }), /pinned to abcdef0 by policy, but the server offered/);
  await assert.rejects(fetchLibrary(cfg(), { fetchFn: server({ redirectTo: 'https://elsewhere.example/x' }) }), /redirected to another host/);
});

test('a read token from policy is sent as a bearer header; cookies only when policy says so', async () => {
  await fetchLibrary(cfg({ auth: 'token', token: 'policy-token' }), { fetchFn: server() });
  assert.equal(requests[0].init.headers.Authorization, 'Bearer policy-token');
  requests = [];
  await fetchLibrary(cfg({ auth: 'cookies' }), { fetchFn: server() });
  assert.equal(requests[0].init.credentials, 'include');
  assert.equal(requests[0].init.headers.Authorization, undefined);
});

test('manifests with unsafe paths or a bad commit are refused; the commit may be left out', () => {
  assert.match(validateManifest({ ...manifest, files: [{ path: '../secret.json', sha256: 'a'.repeat(64) }] })[0], /bad entry/);
  assert.match(validateManifest({ ...manifest, commit: '' })[0], /commit must be 7 to 40 hex digits/);
  const { commit, ...without } = manifest;
  assert.ok(commit);
  assert.deepEqual(validateManifest(without), []);
  assert.equal(libraryUrl('http://localhost:8787/demo/library', 'main', 'library.json'), 'http://localhost:8787/demo/library/library.json');
});

test('sets kept: current, last known good, and the commit the active case is pinned to', () => {
  const s = pruneSets({ current: 'c3', previous: 'c2', sets: { c1: {}, c2: {}, c3: {}, c0: {} } }, 'c0');
  assert.deepEqual(Object.keys(s.sets).sort(), ['c0', 'c2', 'c3']);
});

test('syncLibrary records failures without replacing the last good set, and retires published drafts', async () => {
  state = { settings: { library: { baseUrl: BASE, branch: 'main', host: 'files' } }, library: { current: 'old1234', sets: { old1234: { commit: 'old1234', files: {} } } } };
  globalThis.browser = {
    storage: { local: { get: async (k) => structuredClone(Object.fromEntries([k].flat().filter((x) => x in state).map((x) => [x, state[x]]))), set: async (p) => Object.assign(state, structuredClone(p)) } },
    runtime: { id: 'x', onMessage: { addListener() {} } },
  };
  registerStorageWriter();
  const failed = await syncLibrary({ fetchFn: async () => { throw new Error('offline'); } });
  assert.equal(failed.ok, false);
  assert.equal(state.library.current, 'old1234');
  assert.match(state.library.lastSync.error, /Couldn’t reach the library/);
  const ok = await syncLibrary({ fetchFn: server() });
  assert.equal(ok.ok, true);
  assert.equal(state.library.current, manifest.commit);
  assert.equal(state.library.previous, 'old1234');
});

test('a timed sync fetches only library.json when the commit is the one held, and only changed files otherwise', async () => {
  const have = await fetchLibrary(cfg(), { fetchFn: server() });
  requests = [];
  const same = await fetchLibrary(cfg(), { fetchFn: server(), have });
  assert.deepEqual(same, { unchanged: true, commit: manifest.commit });
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /library\.json$/);
  // A new commit that changes one file: only that file is fetched.
  const { createHash } = await import('node:crypto');
  const changed = Buffer.from(JSON.stringify({ ...JSON.parse(demo('forms/hsr.json')), name: 'Housing support request (changed)' }));
  const next = { ...manifest, commit: 'feedc0de', files: manifest.files.map((f) => (f.path === 'forms/hsr.json' ? { ...f, sha256: createHash('sha256').update(changed).digest('hex') } : f)) };
  requests = [];
  const fetchFn = async (url, init) => {
    const path = /\/raw\/[^/]+\/(.+)$/.exec(new URL(url).pathname)[1];
    if (path === 'library.json') { const body = Buffer.from(JSON.stringify(next)); return { ok: true, status: 200, url, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) }; }
    requests.push({ url, init });
    const body = path === 'forms/hsr.json' ? changed : demo(path);
    return { ok: true, status: 200, url, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  const set = await fetchLibrary(cfg(), { fetchFn, have });
  assert.equal(set.commit, 'feedc0de');
  assert.deepEqual(requests.map((r) => r.url), ['https://git.example.gov.uk/lib/-/raw/feedc0de/forms/hsr.json']);
  assert.equal(set.files['forms/hsr.json'].name, 'Housing support request (changed)');
  assert.equal(Object.keys(set.files).length, manifest.files.length);
});

test('a failed timed sync says nothing until the library is a day out of date', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  const st = (lastSync, lastGood) => ({ current: 'c1', sets: { c1: { syncedAt: '2026-11-20T00:00:00Z' } }, lastSync, lastGood });
  assert.equal(syncFailureShown(st({ ok: false, auto: true, at: 't' }, '2026-11-26T09:00:00Z'), now), false);
  assert.equal(syncFailureShown(st({ ok: false, auto: true, at: 't' }, '2026-11-25T09:00:00Z'), now), true);
  assert.equal(syncFailureShown(st({ ok: false, auto: true, at: 't' }), now), true, 'no good sync since: the set’s own date');
  assert.equal(syncFailureShown(st({ ok: false, at: 't' }, '2026-11-26T09:00:00Z'), now), true, 'asked for: always shown');
  assert.equal(syncFailureShown(st({ ok: true }), now), false);
});

test('syncLibrary with the commit already held records the sync and keeps the set', async () => {
  const set = await fetchLibrary(cfg(), { fetchFn: server() });
  state.settings = { library: { baseUrl: BASE, branch: 'main', host: 'files' } };
  state.library = { current: set.commit, sets: { [set.commit]: set } };
  requests = [];
  const out = await syncLibrary({ fetchFn: server(), auto: true, now: new Date('2026-11-26T10:00:00Z') });
  assert.deepEqual(out, { ok: true, commit: set.commit, changed: false });
  assert.equal(requests.length, 1);
  assert.equal(state.library.lastGood, '2026-11-26T10:00:00.000Z');
  assert.equal(state.library.sets[set.commit].files['forms/hsr.json'].id, set.files['forms/hsr.json'].id);
  requests = [];
  await syncLibrary({ fetchFn: server() });
  assert.equal(requests.length, manifest.files.length + 1, 'Sync now fetches and checks every file');
  const failed = await syncLibrary({ fetchFn: async () => { throw new Error('offline'); }, auto: true });
  assert.equal(failed.ok, false);
  assert.equal(state.library.lastSync.auto, true);
});

// ------------------------------------------------------------------ procedures/ and context/ (docs/plans/procedures.md)

const sha = async (buf) => (await import('node:crypto')).createHash('sha256').update(buf).digest('hex');
// The demo manifest with these files' contents changed (or added), and a server for it.
async function changed(contents) {
  const files = manifest.files.filter((f) => !(f.path in contents));
  for (const [path, body] of Object.entries(contents)) files.push({ path, sha256: await sha(body) });
  return server({ files: contents, manifestOverride: { ...manifest, files } });
}

test('a manifest may list up to 2000 files', () => {
  const list = (n) => ({ ...manifest, files: Array.from({ length: n }, (_, i) => ({ path: `procedures/b${i}.json`, sha256: 'a'.repeat(64) })) });
  assert.deepEqual(validateManifest(list(501)), []);
  assert.deepEqual(validateManifest(list(2000)), []);
  assert.deepEqual(validateManifest(list(2001)), ['library.json lists 2001 files: at most 2000']);
  assert.deepEqual(validateManifest(list(0)), ['library.json lists no files']);
});

test('a manifest may name the sources its procedures come from: folders under procedures/, each with a name', () => {
  const sources = (s) => validateManifest({ ...manifest, sources: s });
  assert.deepEqual(sources({ 'policies-hub': { name: 'Policies Hub' }, Old_2: { name: 'Old handbook', more: 1 } }), []);
  assert.deepEqual(sources({}), []);
  assert.deepEqual(validateManifest({ ...manifest, sources: undefined }), [], 'optional');
  assert.deepEqual(validateManifest(JSON.parse(JSON.stringify(manifest))).length, 0, 'the demo’s');
  for (const bad of [[], 'Policies Hub', null, 3]) assert.deepEqual(sources(bad), ['library.json sources must map a folder under procedures/ to { name }'], JSON.stringify(bad));
  for (const folder of ['', '-hub', 'a/b', 'a.b', '..', 'x'.repeat(41)]) assert.match(sources({ [folder]: { name: 'Hub' } })[0], /a source's folder is 1 to 40 letters, digits, - or _/, folder);
  for (const s of [{}, { name: '' }, { name: '  ' }, { name: 3 }, 'Hub', null, ['Hub']]) assert.deepEqual(sources({ hub: s }), ['library.json sources.hub must have a name'], JSON.stringify(s));
  assert.deepEqual(sources({ hub: { name: 'x'.repeat(40) } }), []);
  assert.deepEqual(sources({ hub: { name: 'x'.repeat(41) } }), ['library.json sources.hub\'s name is over 40 characters']);
  assert.deepEqual(sources({ a: {}, b: { name: 'B' }, 'c.d': { name: 'C' } }).length, 2, 'each bad source is said');
  // Two sources can't share a name, whatever its case and spaces: it names the tab and the groups.
  assert.deepEqual(sources({ hub: { name: 'Policies Hub' }, old: { name: ' policies hub ' } }), ['library.json sources.old has the same name as sources.hub, "policies hub": each source needs its own']);
  assert.deepEqual(sources({ hub: { name: 'Policies Hub' }, old: { name: 'Policies Hub (old)' } }), []);
});

test('a manifest may name the groups its procedures are listed in, by the id a procedure gives, each with a name', () => {
  const groups = (g) => validateManifest({ ...manifest, groups: g });
  assert.deepEqual(groups({ claims: { name: 'Claims' }, Rent_2: { name: 'Rent and tenancy', more: 1 } }), []);
  assert.deepEqual(groups({}), []);
  assert.deepEqual(validateManifest({ ...manifest, groups: undefined }), [], 'optional');
  for (const bad of [[], 'Claims', null, 3]) assert.deepEqual(groups(bad), ['library.json groups must map a group’s id to { name }'], JSON.stringify(bad));
  for (const id of ['', 'a/b', 'a.b', 'a b', 'x'.repeat(41)]) assert.match(groups({ [id]: { name: 'Claims' } })[0], /a group's id is 1 to 40 letters, digits, - or _/, id);
  for (const g of [{}, { name: '' }, { name: '  ' }, { name: 3 }, 'Claims', null, ['Claims']]) assert.deepEqual(groups({ claims: g }), ['library.json groups.claims must have a name'], JSON.stringify(g));
  assert.deepEqual(groups({ claims: { name: 'x'.repeat(80) } }), []);
  assert.deepEqual(groups({ claims: { name: 'x'.repeat(81) } }), ['library.json groups.claims\'s name is over 80 characters']);
  // Two groups can't share a name, whatever its case and spaces: it names the group's row.
  assert.deepEqual(groups({ claims: { name: 'Claims' }, old: { name: ' claims ' } }), ['library.json groups.old has the same name as groups.claims, "claims": each group needs its own']);
});

test('a manifest with bad sources is refused by a sync, and the library held is kept', async () => {
  const have = await fetchLibrary(cfg(), { fetchFn: server() });
  state = { settings: { library: { baseUrl: BASE, branch: 'main', host: 'files' } }, library: { current: have.commit, sets: { [have.commit]: have } } };
  globalThis.browser = {
    storage: { local: { get: async (k) => structuredClone(Object.fromEntries([k].flat().filter((x) => x in state).map((x) => [x, state[x]]))), set: async (p) => Object.assign(state, structuredClone(p)) } },
    runtime: { id: 'x', onMessage: { addListener() {} } },
  };
  registerStorageWriter();
  const bad = { ...manifest, commit: 'b0b0b0b', sources: { 'northshire-handbook': { name: 'x'.repeat(41) } } };
  const out = await syncLibrary({ fetchFn: server({ manifestOverride: bad }) });
  assert.equal(out.ok, false);
  assert.match(state.library.lastSync.error, /sources\.northshire-handbook's name is over 40 characters/);
  assert.equal(state.library.current, have.commit);
  assert.deepEqual(Object.keys(state.library.sets), [have.commit]);
});

test('only context/ may have Markdown or text files', () => {
  const paths = (...p) => validateManifest({ ...manifest, files: p.map((path) => ({ path, sha256: 'a'.repeat(64) })) });
  assert.deepEqual(paths('context/systems/cm.md', 'context/glossary.txt', 'context/notes.json', 'procedures/a.json'), []);
  assert.deepEqual(paths('context/a/b.c/d-e_f.md'), []);
  for (const bad of ['notes.md', 'procedures/a.md', 'context/../x.md', 'context/a.html', 'context/.md/../b.md', 'flows/context/a.md',
    'context//a.md', 'context/./a.md', 'context/.hidden.md', 'context/a/.md', 'context/.md', 'context/-a.md', 'context/a/', 'context.md']) assert.match(paths(bad)[0], /bad entry/, bad);
});

test('a sync keeps procedures and context notes as text, and they are indexed', async () => {
  const set = await fetchLibrary(cfg(), { fetchFn: server() });
  assert.equal(set.files['procedures/northshire-handbook/rent-support-review.json'], demo('procedures/northshire-handbook/rent-support-review.json').toString('utf8'));
  assert.equal(typeof set.files['context/systems/harbourHomes.md'], 'string');
  assert.equal(typeof set.files['forms/hsr.json'], 'object');
  const lib = indexLibrary(set);
  assert.deepEqual(lib.procedures.map((b) => b.id), ['arrears-recovery', 'change-of-circumstances', 'rent-support-review']);
  assert.deepEqual(lib.context.map((c) => c.path), ['context/systems/harbourHomes.md']);
});

test('a bad procedure, duplicate ids, or a context file that isn’t UTF-8 or is too big are left out: the rest of the commit is taken', async () => {
  // Each with a changed form beside it: the change is taken, and the bad file is reported, not a reason to refuse the set.
  const form = Buffer.from(JSON.stringify({ ...JSON.parse(demo('forms/hsr.json')), name: 'Housing support request (changed)' }));
  const access = demo('access.json');
  const cases = {
    'procedures/northshire-handbook/rent-support-review.json': [Buffer.from('{"schema":"powerloader-procedure/1"}'), /The procedure has no id/],
    'procedures/copy.json': [demo('procedures/northshire-handbook/rent-support-review.json'), /has the same id, rent-support-review/],
    'procedures/future.json': [Buffer.from(JSON.stringify({ ...JSON.parse(demo('procedures/northshire-handbook/change-of-circumstances.json')), id: 'future', values: [{ id: 'when', name: 'When', type: 'duration' }] })), /type/],
    'context/systems/harbourHomes.md': [Buffer.from([0x23, 0x20, 0xff, 0xfe]), /isn’t UTF-8 text/],
    'context/big.md': [Buffer.from('x'.repeat(100_001)), /over 100000 bytes/],
  };
  for (const [path, [body, why]] of Object.entries(cases)) {
    const set = await fetchLibrary(cfg(), { fetchFn: await changed({ [path]: body, 'forms/hsr.json': form, 'access.json': access }) });
    const lib = indexLibrary(set);
    assert.deepEqual(lib.problems, [], path);
    assert.equal(lib.forms.hsr.name, 'Housing support request (changed)', path);
    assert.ok(lib.access && lib.flows.length > 0, path);
    assert.match(lib.procedureProblems.find((p) => p.path === path).errors.join(' '), why, path);
  }
  // Not parsed as JSON: Markdown is fine.
  const set = await fetchLibrary(cfg(), { fetchFn: await changed({ 'context/glossary.md': Buffer.from('# Glossary\n\n- **CoC**: change of circumstances\n') }) });
  assert.equal(set.files['context/glossary.md'], '# Glossary\n\n- **CoC**: change of circumstances\n');
});

test('syncLibrary takes a commit with a bad procedure as the current library', async () => {
  state = { settings: { library: { baseUrl: BASE, branch: 'main', host: 'files' } } };
  globalThis.browser = {
    storage: { local: { get: async (k) => structuredClone(Object.fromEntries([k].flat().filter((x) => x in state).map((x) => [x, state[x]]))), set: async (p) => Object.assign(state, structuredClone(p)) } },
    runtime: { id: 'x', onMessage: { addListener() {} } },
  };
  registerStorageWriter();
  const out = await syncLibrary({ fetchFn: await changed({ 'procedures/bad.json': Buffer.from('not json') }) });
  assert.equal(out.ok, true);
  assert.equal(state.library.current, manifest.commit);
  assert.equal(state.library.sets[manifest.commit].files['procedures/bad.json'], 'not json');
});

test('a held copy is reused only as this version keeps it: a procedure held parsed is fetched again as text', async () => {
  const have = await fetchLibrary(cfg(), { fetchFn: server() });
  have.files['procedures/northshire-handbook/rent-support-review.json'] = JSON.parse(have.files['procedures/northshire-handbook/rent-support-review.json']);
  const next = { ...manifest, commit: 'feedc0de' };
  requests = [];
  const fetchFn = async (url) => {
    const path = /\/raw\/[^/]+\/(.+)$/.exec(new URL(url).pathname)[1];
    const body = path === 'library.json' ? Buffer.from(JSON.stringify(next)) : demo(path);
    if (path !== 'library.json') requests.push(path);
    return { ok: true, status: 200, url, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  const set = await fetchLibrary(cfg(), { fetchFn, have });
  assert.deepEqual(requests, ['procedures/northshire-handbook/rent-support-review.json']);
  assert.equal(typeof set.files['procedures/northshire-handbook/rent-support-review.json'], 'string');
});

test('on the same commit, a set whose text files another version kept parsed is fetched again, not called unchanged', async () => {
  const have = await fetchLibrary(cfg(), { fetchFn: server() });
  requests = [];
  assert.deepEqual(await fetchLibrary(cfg(), { fetchFn: server(), have }), { unchanged: true, commit: manifest.commit });
  assert.equal(requests.length, 1);
  // A context note that isn't UTF-8 is held as null: that is how this version keeps it, so still unchanged.
  const nulled = { ...have, files: { ...have.files, 'context/systems/harbourHomes.md': null } };
  assert.equal((await fetchLibrary(cfg(), { fetchFn: server(), have: nulled })).unchanged, true);
  const parsed = { ...have, files: { ...have.files, 'procedures/northshire-handbook/rent-support-review.json': JSON.parse(have.files['procedures/northshire-handbook/rent-support-review.json']) } };
  requests = [];
  const set = await fetchLibrary(cfg(), { fetchFn: server(), have: parsed });
  assert.equal(set.unchanged, undefined);
  assert.equal(typeof set.files['procedures/northshire-handbook/rent-support-review.json'], 'string');
  assert.deepEqual(requests.map((r) => new URL(r.url).pathname.split(`/${manifest.commit}/`)[1]).filter(Boolean), ['procedures/northshire-handbook/rent-support-review.json'], 'only that file is fetched');
});

test('a held JSON file is reused whatever it parsed to, even text', async () => {
  const note = Buffer.from('"a JSON file that is a string"');
  const fetchFn = await changed({ 'extra/note.json': note });
  const have = await fetchLibrary(cfg(), { fetchFn });
  assert.equal(have.files['extra/note.json'], 'a JSON file that is a string');
  requests = [];
  const next = await fetchLibrary(cfg(), { fetchFn, have: { ...have, commit: 'feedc0de' } });
  assert.equal(next.files['extra/note.json'], 'a JSON file that is a string');
  assert.equal(requests.filter((r) => !r.url.endsWith('library.json')).length, 0, 'nothing fetched again');
});

test('a procedure or note too large to fetch is left out with its reason; any other file too large, or a missing one, still refuses the commit', async () => {
  const huge = Buffer.alloc(2_000_001, 0x20);
  const fetchFn = await changed({ 'procedures/huge.json': huge, 'context/huge.md': huge });
  const set = await fetchLibrary(cfg(), { fetchFn });
  assert.equal(set.files['procedures/huge.json'], null);
  assert.deepEqual(set.skipped, { 'procedures/huge.json': 'The file is over 2000000 bytes', 'context/huge.md': 'The file is over 2000000 bytes' });
  const lib = indexLibrary(set);
  assert.deepEqual(lib.problems, []);
  assert.deepEqual(lib.procedureProblems.map((p) => [p.path, p.errors[0]]), [['procedures/huge.json', 'The file is over 2000000 bytes'], ['context/huge.md', 'The file is over 2000000 bytes']]);
  // Left out for its size, it is fetched (and its hash checked) again at the next sync, never reused.
  requests = [];
  const next = await fetchLibrary(cfg(), { fetchFn, have: { ...set, commit: 'feedc0de' } });
  assert.equal(requests.filter((r) => /huge/.test(r.url)).length, 2);
  assert.deepEqual(next.skipped, set.skipped);
  // Its hash is checked though it isn't kept: a file that doesn't match refuses the commit, as any does.
  const other = Buffer.alloc(2_000_001, 0x21);
  const files = manifest.files.concat({ path: 'procedures/huge.json', sha256: await sha(huge) });
  await assert.rejects(fetchLibrary(cfg(), { fetchFn: server({ files: { 'procedures/huge.json': other }, manifestOverride: { ...manifest, files } }) }), /procedures\/huge\.json doesn’t match the library manifest \(wrong hash\)/);
  // A library with nothing left out has no skipped at all.
  assert.equal('skipped' in await fetchLibrary(cfg(), { fetchFn: server() }), false);
  await assert.rejects(fetchLibrary(cfg(), { fetchFn: await changed({ 'forms/huge.json': huge }) }), /A library file is too large/);
  const missing = async (url, init) => (url.endsWith('/procedures/northshire-handbook/rent-support-review.json') ? { ok: false, status: 404, url } : server()(url, init));
  await assert.rejects(fetchLibrary(cfg(), { fetchFn: missing }), /HTTP 404 for rent-support-review\.json/);
});

test('the index of a stored set is cached by its commit and when it was synced, so Sync now on the same commit is seen', async () => {
  const { indexedCount, libraryAt } = await import('../../extension/lib/core.js');
  const set = await fetchLibrary(cfg(), { fetchFn: server(), now: new Date('2026-12-04T09:00:00Z') });
  const first = libraryAt({ sets: { [set.commit]: set } }, set.commit);
  assert.equal(libraryAt({ sets: { [set.commit]: structuredClone(set) } }, set.commit), first, 'the same sync: indexed once');
  // Held parsed by another version, then fetched again on the same commit: the new copy is indexed.
  const old = { ...set, syncedAt: '2026-12-01T09:00:00.000Z', files: { ...set.files, 'procedures/northshire-handbook/rent-support-review.json': JSON.parse(set.files['procedures/northshire-handbook/rent-support-review.json']) } };
  assert.match(libraryAt({ sets: { [set.commit]: old } }, set.commit).procedureProblems[0].errors[0], /sync the library again/);
  assert.deepEqual(libraryAt({ sets: { [set.commit]: set } }, set.commit).procedureProblems, []);
  assert.equal(indexedCount(set.commit), 1, 'only the latest copy of a commit is kept');
});

// ------------------------------------------------------------------ which commit (docs/plans/library-head-commit.md)

const body = (buf) => ({ arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
const json = (v) => Buffer.from(JSON.stringify(v));

// A web server with no commits: library.json and the files at the address, whatever the commit.
function webServer({ manifestOverride } = {}) {
  return async (url, init) => {
    requests.push({ url, init });
    const path = new URL(url).pathname.replace(/^\/lib\//, '');
    return { ok: true, status: 200, url, ...body(path === 'library.json' ? json(manifestOverride || manifest) : demo(path)) };
  };
}

const GITLAB = 'https://git.example.gov.uk/casework/lib/-/raw/{ref}/';
const HEAD = 'c0ffee1234567890abcdef1234567890abcdef12';
const BRANCH_API = 'https://git.example.gov.uk/api/v4/projects/casework%2Flib/repository/branches/main';
// GitLab: the branch's head from its API, and files only at a commit. library.json still names a commit, a stale one,
// as it does when CI can't write the commit it is in.
function gitlab({ head = HEAD, manifestOverride = { ...manifest, commit: 'dead000' }, branches = { main: head } } = {}) {
  return async (url, init) => {
    requests.push({ url, init });
    const u = new URL(url);
    const api = /^\/api\/v4\/projects\/casework%2Flib\/repository\/branches\/(.+)$/.exec(u.pathname);
    if (api) {
      const id = branches[decodeURIComponent(api[1])];
      return id ? { ok: true, status: 200, url, ...body(json({ name: api[1], commit: { id, short_id: id.slice(0, 8), title: 'Add the arrears form' } })) } : { ok: false, status: 404, url };
    }
    const [, ref, path] = /\/casework\/lib\/-\/raw\/([^/]+)\/(.+)$/.exec(u.pathname);
    if (!head.startsWith(ref) || ref.length < 7) return { ok: false, status: 404, url };
    return { ok: true, status: 200, url, ...body(path === 'library.json' ? json(manifestOverride) : demo(path)) };
  };
}
const glCfg = (extra = {}) => ({ baseUrl: GITLAB, branch: 'main', auth: 'none', host: 'auto', ...extra });

test('a GitLab raw-file address is read through GitLab; any other address as files', () => {
  assert.equal(libraryHost(GITLAB), 'gitlab');
  assert.equal(libraryHost('https://git.example.gov.uk/casework/lib/-/raw/{ref}/library/'), 'gitlab');
  assert.equal(libraryHost('https://files.example.gov.uk/lib/'), 'files');
  assert.equal(libraryHost('https://git.example.gov.uk/casework/lib/raw/{ref}/'), 'files');
  assert.equal(libraryHost(GITLAB, 'files'), 'files', 'policy decides when it says');
  assert.equal(libraryHost('https://files.example.gov.uk/{ref}/', 'gitlab'), 'gitlab');
  assert.equal(gitlabBranchUrl(GITLAB, 'main'), BRANCH_API);
  assert.equal(gitlabBranchUrl('https://git.example.gov.uk/a/b/c/-/raw/{ref}/lib/', 'release/2'), 'https://git.example.gov.uk/api/v4/projects/a%2Fb%2Fc/repository/branches/release%2F2');
  assert.throws(() => gitlabBranchUrl('https://git.example.gov.uk/lib/-/raw/{ref}/', 'main'), /isn’t a GitLab raw-file address/);
});

test('on GitLab, the branch’s head comes from the API, and library.json and every file are read at it', async () => {
  const set = await fetchLibrary(glCfg(), { fetchFn: gitlab() });
  assert.equal(set.commit, HEAD.slice(0, 8), 'known by the head, not by the stale commit library.json names');
  assert.equal(requests[0].url, BRANCH_API);
  assert.equal(requests[1].url, `https://git.example.gov.uk/casework/lib/-/raw/${HEAD}/library.json`);
  assert.ok(requests.slice(1).every((r) => r.url.includes(`/raw/${HEAD}/`)));
  assert.equal(Object.keys(set.files).length, manifest.files.length);
  assert.equal(requests[0].init.redirect, 'error');
  // With no message in library.json, the commit's title.
  const { message, ...plain } = manifest;
  assert.ok(message);
  assert.equal((await fetchLibrary(glCfg(), { fetchFn: gitlab({ manifestOverride: plain }) })).message, 'Add the arrears form');
});

test('on GitLab, a timed sync at the same head reads only the branch and library.json', async () => {
  const have = await fetchLibrary(glCfg(), { fetchFn: gitlab() });
  requests = [];
  assert.deepEqual(await fetchLibrary(glCfg(), { fetchFn: gitlab(), have }), { unchanged: true, commit: HEAD.slice(0, 8) });
  assert.equal(requests.length, 2);
  // A new head: a new commit, with each file whose hash is the same reused.
  const next = 'beef00001234567890abcdef1234567890abcdef';
  requests = [];
  const set = await fetchLibrary(glCfg(), { fetchFn: gitlab({ head: next }), have });
  assert.equal(set.commit, 'beef0000');
  assert.equal(requests.length, 2, 'nothing changed but the commit');
});

test('on GitLab, the sign-in goes to the API too, and a missing branch says so', async () => {
  await fetchLibrary(glCfg({ auth: 'token', token: 'read-token' }), { fetchFn: gitlab() });
  assert.equal(requests[0].init.headers.Authorization, 'Bearer read-token');
  requests = [];
  await fetchLibrary(glCfg({ auth: 'cookies' }), { fetchFn: gitlab() });
  assert.equal(requests[0].init.credentials, 'include');
  await assert.rejects(fetchLibrary(glCfg({ branch: 'nope' }), { fetchFn: gitlab() }), /GitLab found no branch “nope”/);
  const odd = async (url) => ({ ok: true, status: 200, url, ...body(json({ commit: { id: 'main' } })) });
  await assert.rejects(fetchLibrary(glCfg(), { fetchFn: odd }), /names no commit/);
});

test('on GitLab, a pinned commit is read without asking for the branch', async () => {
  const set = await fetchLibrary(glCfg({ pinCommit: HEAD.slice(0, 7) }), { fetchFn: gitlab() });
  assert.equal(set.commit, HEAD.slice(0, 7));
  assert.ok(requests.every((r) => r.url.includes(`/raw/${HEAD.slice(0, 7)}/`)));
});

test('on GitLab, the API is allowed by the library’s own patterns, and asked nothing when they refuse it', async () => {
  await fetchLibrary(glCfg({ allowed: ['https://git.example.gov.uk/casework/*'] }), { fetchFn: gitlab() });
  assert.equal(requests[0].url, BRANCH_API);
  requests = [];
  await assert.rejects(fetchLibrary(glCfg({ allowed: ['https://git.example.gov.uk/other/*'] }), { fetchFn: gitlab() }), /doesn’t allow this address/);
  assert.equal(requests.length, 0);
});

test('on a web server, the commit is made from library.json’s files, as the demo library’s build makes it', async () => {
  const base = 'https://files.example.gov.uk/lib/';
  const { commit, ...without } = manifest;
  const set = await fetchLibrary(cfg({ baseUrl: base, host: 'auto' }), { fetchFn: webServer({ manifestOverride: without }) });
  assert.equal(set.commit, await contentCommit(manifest));
  assert.equal(set.commit, commit);
  // A commit library.json names is no use without {ref} in the address: it is the files that say which.
  const stale = await fetchLibrary(cfg({ baseUrl: base, host: 'auto' }), { fetchFn: webServer({ manifestOverride: { ...manifest, commit: 'dead000' } }) });
  assert.equal(stale.commit, commit);
  // Pinned by the commit library.json names, as before.
  assert.equal((await fetchLibrary(cfg({ baseUrl: base, pinCommit: commit }), { fetchFn: webServer() })).commit, commit);
});
