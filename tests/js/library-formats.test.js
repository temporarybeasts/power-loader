// Library formats: a file in a version this one can't read is refused, never read as another; a library keeps
// older formats beside its own, and a sync reads the newest this version knows (extension/lib/schemas.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { demoSet } from './helpers/library.js';
import { indexLibrary } from '../../extension/lib/library.js';
import { fetchLibrary, pickFormat, validateManifest } from '../../extension/lib/library-sync.js';
import { FORMATS, LIBRARY_FORMAT, formatOf, readsSchema, unreadableSchemas } from '../../extension/lib/schemas.js';
import { importFlow } from '../../extension/lib/flows.js';
import { buildManifests, libraryFormat, root as libraryRoot } from '../../tools/build-demo-library.mjs';
import { publishedLibraryTag } from '../../tools/published-library.mjs';

const read = (p) => readFileSync(new URL(`../../demo/library/${p}`, import.meta.url));

test('this version reads every version of a type up to the newest it knows, and no type it has never heard of', () => {
  assert.equal(LIBRARY_FORMAT, 2);
  assert.ok(readsSchema('powerloader-profile/1') && readsSchema('powerloader-profile/2'));
  assert.ok(!readsSchema('powerloader-profile/3'));
  assert.ok(!readsSchema('powerloader-widget/1'));
  // The library's own manifest and the other files with a reader of their own are theirs to judge.
  assert.ok(readsSchema('powerloader-library/1') && readsSchema('powerloader-backup/1'));
  // Found at any depth: a flow holds its templates.
  assert.deepEqual(unreadableSchemas({ schema: 'powerloader-flow/1', pages: [{ profile: { schema: 'powerloader-profile/3' } }] }), ['powerloader-profile/3']);
});

test('a library’s format is the lowest that holds every file', () => {
  assert.equal(formatOf(['powerloader-form/1', 'powerloader-profile/1']), 1);
  assert.equal(formatOf(['powerloader-form/1', 'powerloader-profile/2', 'powerloader-library/1']), 2);
  assert.equal(formatOf(['powerloader-profile/3']), null);
  // A released format is never changed: format 1 is what 1.4.1 reads.
  assert.equal(FORMATS[1]['powerloader-profile'], 1);
});

test('every kind of library file in a version this one can’t read is a problem, not read as another', () => {
  const set = demoSet();
  const flowPath = Object.keys(set.files).find((p) => p.startsWith('flows/'));
  const bump = (doc) => ({ ...doc, schema: doc.schema.replace(/\/\d+$/, '/99') });
  const cases = {
    'fields.json': bump(set.files['fields.json']),
    'privacy.json': bump(set.files['privacy.json']),
    'access.json': bump(set.files['access.json']),
    'forms/dhp.json': bump(set.files['forms/dhp.json']),
    'profiles/pages/biv/employment.json': bump(set.files['profiles/pages/biv/employment.json']),
    'profiles/fill/dhp.json': bump(set.files['profiles/fill/dhp.json']),
    'profiles/documents/payslip.json': bump(set.files['profiles/documents/payslip.json']),
    [flowPath]: { ...set.files[flowPath], pages: set.files[flowPath].pages.map((p) => (p.profile ? { ...p, profile: bump(p.profile) } : p)) },
    'forms/new.json': { schema: 'powerloader-widget/1', id: 'new' },
  };
  for (const [p, doc] of Object.entries(cases)) {
    const lib = indexLibrary({ ...set, files: { ...set.files, [p]: doc } });
    const errors = lib.problems.filter((x) => x.path === p).flatMap((x) => x.errors);
    assert.ok(errors.some((e) => /can’t read\. Update Power Loader/.test(e)), `${p} at an unknown version was read: ${errors}`);
  }
});

test('a flow file with a template this version can’t read is refused on import, and so is the template itself', () => {
  const set = demoSet();
  const flow = set.files[Object.keys(set.files).find((p) => p.startsWith('flows/'))];
  const newer = { ...flow, pages: flow.pages.map((p) => (p.profile ? { ...p, profile: { ...p.profile, schema: 'powerloader-profile/3' } } : p)) };
  assert.throws(() => importFlow(newer), /needs a newer Power Loader.*powerloader-profile\/3/);
  assert.ok(importFlow(flow).pages.length);
  const errors = globalThis.PowerLoaderExtract.validateProfile({ ...set.files['profiles/pages/biv/employment.json'], schema: 'powerloader-profile/3' });
  assert.match(errors[0], /powerloader-profile\/3, which this version of Power Loader can’t read/);
});

test('a sync picks the newest format this version reads: the library’s own, else the newest older one, else says to update', () => {
  assert.deepEqual(pickFormat({}), { dir: '' });
  assert.deepEqual(pickFormat({ format: 2 }), { dir: '' });
  assert.deepEqual(pickFormat({ format: 3, older: { 1: 'older/1/', 2: 'older/2/' } }), { dir: 'older/2/', format: 2 });
  assert.deepEqual(pickFormat({ format: 3, older: { 1: 'older/1/' } }, 1), { dir: 'older/1/', format: 1 });
  assert.throws(() => pickFormat({ format: 3 }), /needs a newer Power Loader: it is in format 3, and this version reads up to format 2/);
  assert.match(validateManifest({ schema: 'powerloader-library/1', commit: 'abcdef0', files: [{ path: 'a.json', sha256: 'a'.repeat(64) }], older: { 1: '../x/' } })[0], /older must map/);
  assert.match(validateManifest({ schema: 'powerloader-library/1', commit: 'abcdef0', files: [{ path: 'a.json', sha256: 'a'.repeat(64) }], format: 'two' })[0], /format must be/);
});

// The demo library served from disk, as a git host serves raw files: library.json by branch, files by commit.
function serve(manifests, rootOverride) {
  const requests = [];
  const fetchFn = async (url) => {
    requests.push(url);
    const [, ref, p] = /\/raw\/([^/]+)\/(.+)$/.exec(new URL(url).pathname);
    let body;
    if (p.endsWith('library.json')) {
      const m = p === 'library.json' ? { ...manifests['library.json'], ...rootOverride } : manifests[p];
      body = Buffer.from(JSON.stringify(m));
    } else {
      const dir = p.startsWith('older/') ? `${p.split('/').slice(0, 2).join('/')}/` : '';
      const commit = manifests[`${dir}library.json`].commit;
      if (ref !== commit) return { ok: false, status: 404, url };
      body = read(p);
    }
    return { ok: true, status: 200, url, arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) };
  };
  return { fetchFn, requests, manifests };
}
test('the demo library keeps format 1 under older/1/, and a version that reads only it syncs that whole library', async () => {
  const built = await buildManifests();
  assert.equal(built['library.json'].format, 2);
  assert.deepEqual(built['library.json'].older, { 1: 'older/1/' });
  assert.equal(built['older/1/library.json'].format, 1);
  assert.equal(await libraryFormat(path.join(libraryRoot, 'older/1')), 1);
  // The root's files never include an older format's.
  assert.ok(built['library.json'].files.every((f) => !f.path.startsWith('older/')));

  const cfg = { baseUrl: 'https://git.example.gov.uk/lib/-/raw/{ref}/', branch: 'main', auth: 'none', host: 'files' };
  const now = serve(built);
  const set = await fetchLibrary(cfg, { fetchFn: now.fetchFn });
  assert.equal(set.dir, undefined);
  assert.equal(set.manifest.format, 2);

  // The library moved on to a format this version doesn't read: it syncs older/1/, the library as 1.4.1 had it.
  const ahead = serve(built, { format: 99 });
  const old = await fetchLibrary(cfg, { fetchFn: ahead.fetchFn });
  assert.equal(old.dir, 'older/1/');
  assert.equal(old.commit, built['older/1/library.json'].commit);
  assert.ok(ahead.requests.some((u) => u.endsWith('/raw/main/older/1/library.json')));
  assert.ok(ahead.requests.filter((u) => !u.endsWith('library.json')).every((u) => u.includes(`/raw/${old.commit}/older/1/`)));
  assert.equal(old.files['profiles/pages/biv/employment.json'].schema, 'powerloader-profile/1');
  assert.deepEqual(indexLibrary(old).problems, []);
  // Held as format 1, the same commit is fetched again once the library's own format can be read.
  const again = await fetchLibrary(cfg, { fetchFn: now.fetchFn, have: old });
  assert.notEqual(again.unchanged, true);
  assert.equal((await fetchLibrary(cfg, { fetchFn: ahead.fetchFn, have: old })).unchanged, true);

  // Nothing this version reads: refused, with the reason.
  await assert.rejects(fetchLibrary(cfg, { fetchFn: serve(built, { format: 99, older: undefined }).fetchFn }), /needs a newer Power Loader/);
});

test('the site publishes the library from the newest tag: a published release’s or a library-* tag', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pl-tags-'));
  try {
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
    git('init', '-q');
    const commit = (n, when) => {
      writeFileSync(path.join(dir, 'f'), String(n));
      git('add', 'f');
      execFileSync('git', ['-C', dir, 'commit', '-qm', String(n)], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } });
    };
    commit(1, '2026-12-01T10:00:00Z'); git('tag', 'v1.4.1');
    commit(2, '2026-12-02T10:00:00Z'); git('tag', 'v1.5.0');
    assert.equal(publishedLibraryTag(dir, ['v1.4.1']), 'v1.4.1');
    assert.equal(publishedLibraryTag(dir, ['v1.5.0', 'v1.4.1']), 'v1.5.0');
    commit(3, '2026-12-03T10:00:00Z'); git('tag', 'library-2026-12-03');
    assert.equal(publishedLibraryTag(dir, ['v1.5.0', 'v1.4.1']), 'library-2026-12-03');
    assert.equal(publishedLibraryTag(dir, []), 'library-2026-12-03');
    commit(4, '2026-12-04T10:00:00Z'); git('tag', 'v1.6.0');
    assert.equal(publishedLibraryTag(dir, ['v1.6.0', 'v1.5.0']), 'v1.6.0');
    assert.throws(() => publishedLibraryTag(dir, ['v9.9.9']), /fetch the tags/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
