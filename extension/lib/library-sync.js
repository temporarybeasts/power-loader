// Reading the forms library. A git URL isn't a download protocol, so the library publishes a manifest
// (library.json) at each commit, listing every file with its SHA-256. One sync is all from one commit:
// every file is checked against the manifest and validated before the set replaces the last known good one.
// Which commit: on GitLab, the branch's head, from GitLab's API, and library.json and every file are read at it. A file
// can't name the commit it is in, so the manifest's own `commit` is never trusted there (docs/plans/library-head-commit.md).
/* global browser */
import { mutateStorage } from './storage.js';
import { MAX_SOURCE_NAME, SOURCE_FOLDER, indexLibrary, isTextPath, sourceName } from './library.js';
import { MAX_GROUP_NAME, groupName, isGroupId } from './procedures.js';
import { allowedFor, checkAllowed, getPolicy } from './policy.js';
import { sha256Hex } from './hash.js';
import { recordFailure } from './diagnostics.js';
import { LIBRARY_FORMAT } from './schemas.js';

const MAX_FILE = 2_000_000;
// A library may carry hundreds of procedures (procedures/), so the manifest may list this many files.
export const MAX_FILES = 2000;

// Where the library comes from: policy first (locked), then the caseworker's settings.
export async function libraryConfig() {
  const { values, locked } = await getPolicy();
  const { settings = {} } = await browser.storage.local.get('settings');
  const mine = settings.library || {};
  const pick = (k) => (locked.has(`library.${k}`) ? values.library[k] : mine[k] ?? values.library[k]);
  return {
    baseUrl: pick('baseUrl'), branch: pick('branch') || 'main', pinCommit: values.library.pinCommit, host: pick('host') || 'auto',
    auth: values.library.auth, token: values.library.token, syncMinutes: values.library.syncMinutes,
    // A built-in policy file may allow the address by pattern: every file address is checked as it is fetched.
    allowed: allowedFor({ values }, 'library.baseUrl'),
    locked: { baseUrl: locked.has('library.baseUrl'), branch: locked.has('library.branch') },
  };
}

// "{ref}" in the address is replaced by the branch, or by the commit once the manifest names it.
export function libraryUrl(base, ref, path = '') {
  const b = String(base).includes('{ref}') ? String(base).replace('{ref}', encodeURIComponent(ref)) : String(base);
  const url = new URL(b.endsWith('/') ? b : `${b}/`);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Use HTTPS for remote libraries or HTTP on loopback');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('The library address must not contain credentials, query parameters or a fragment');
  const result = new URL(path, url);
  if (result.origin !== url.origin || (url.protocol === 'https:' && result.protocol !== 'https:')) throw new Error('Library files must stay on the library origin');
  return result.href;
}

/**
 * Where the library is hosted, which says how its commit is found: 'gitlab' (the branch's head from GitLab's API) or
 * 'files' (any other web server or git host: the commit library.json names, or one made from its contents).
 * host 'auto' (the default) is GitLab when the address is a GitLab raw-file address (…/-/raw/{ref}/…).
 */
export function libraryHost(base, host = 'auto') {
  if (host === 'gitlab' || host === 'files') return host;
  const b = String(base || '');
  return b.includes('{ref}') && /\/-\/raw\/\{ref\}(?:\/|$)/.test(b) ? 'gitlab' : 'files';
}

/**
 * The address of GitLab's API for the branch, from a raw-file address: https://host/group/project/-/raw/{ref}/…
 * gives https://host/api/v4/projects/group%2Fproject/repository/branches/{branch}. A GitLab served from a folder
 * (https://host/gitlab/…) isn't supported: the folder can't be told apart from the project's group.
 */
export function gitlabBranchUrl(base, branch) {
  const url = new URL(libraryUrl(base, 'HEAD'));
  const at = url.pathname.indexOf('/-/raw/');
  const project = decodeURIComponent(url.pathname.slice(1, at)).replace(/\/+$/, '');
  if (at < 0 || !project.includes('/')) throw new Error('The library address isn’t a GitLab raw-file address (…/group/project/-/raw/{ref}/)');
  return `${url.origin}/api/v4/projects/${encodeURIComponent(project)}/repository/branches/${encodeURIComponent(branch)}`;
}

const HEX_COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/; // SHA-1, or SHA-256 for a repository that uses it
// The commit a set is known by: short, as GitLab shows it. Files are fetched at the full one.
const shortCommit = (c) => c.slice(0, 8);

/** The branch's head on GitLab: { commit, title }. The address is checked as the library's own (allowed patterns). */
async function gitlabHead(cfg, fetchFn) {
  const api = gitlabBranchUrl(cfg.baseUrl, cfg.branch);
  let bytes;
  try {
    bytes = await get(api, cfg, fetchFn, { allowedAs: libraryUrl(cfg.baseUrl, cfg.branch, 'library.json') });
  } catch (e) {
    // GitLab answers 404 for a project the caseworker can't see as well as for one that isn't there.
    if (/HTTP 404/.test(e.message)) throw new Error(`GitLab found no branch “${cfg.branch}” in this project. Check the library address and branch, and that you can sign in to the project.`);
    throw e;
  }
  let b;
  try { b = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error('GitLab’s answer about the branch isn’t JSON. Check the library address.'); }
  const commit = b?.commit?.id;
  if (typeof commit !== 'string' || !HEX_COMMIT.test(commit)) throw new Error('GitLab’s answer about the branch names no commit');
  return { commit, title: typeof b.commit.title === 'string' ? b.commit.title : '' };
}

// A library on a plain web server has no commit: one is made from what library.json lists, so the same files are
// the same commit. The demo library's build makes the same one (tools/build-demo-library.mjs).
export async function contentCommit(m) {
  const list = m.files.map((f) => `${f.path}:${f.sha256}`).join('\n');
  return (await sha256Hex(new TextEncoder().encode(list))).slice(0, 7);
}

export function libraryOrigin(base) {
  const u = new URL(libraryUrl(base, 'main'));
  return `${u.protocol}//${u.hostname}/*`;
}

// JSON files, and the plain-text notes under context/ (Markdown or text), each of whose folders and name starts
// with a letter or digit.
const safePath = (p) => typeof p === 'string' && (/^[A-Za-z0-9][A-Za-z0-9._/-]*\.json$/.test(p) || /^context(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+\.(?:md|txt)$/.test(p)) && !p.split('/').includes('..');

// Is a held copy of a file kept as this version keeps it? Procedures and context notes as text (or null, for one
// that isn't UTF-8); any other file as parsed JSON.
const heldAsKept = (path, copy) => (isTextPath(path) ? typeof copy === 'string' || copy === null : copy !== undefined);

// sources: the names of the folders under procedures/ that procedures come from, { [folder]: { name } }
// (lib/library.js sourceOf()). The name is what the Build tab and its groups are called, so two sources can't share one.
function sourcesErrors(sources) {
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return ['library.json sources must map a folder under procedures/ to { name }'];
  const errors = [];
  const seen = new Map();
  for (const [folder, s] of Object.entries(sources)) {
    const at = `library.json sources.${folder.slice(0, 40)}`;
    if (!SOURCE_FOLDER.test(folder)) errors.push(`${at}: a source's folder is 1 to 40 letters, digits, - or _, starting with a letter or digit`);
    else if (!s || typeof s !== 'object' || Array.isArray(s) || typeof s.name !== 'string' || !s.name.trim()) errors.push(`${at} must have a name`);
    else if (!sourceName(s)) errors.push(`${at}'s name is over ${MAX_SOURCE_NAME} characters`);
    else {
      const key = s.name.trim().toLowerCase();
      if (seen.has(key)) errors.push(`${at} has the same name as sources.${seen.get(key)}, ${JSON.stringify(s.name.trim())}: each source needs its own`);
      else seen.set(key, folder);
    }
  }
  return errors;
}

// groups: the groups a library's procedures are listed in, by the id a procedure gives as its `group`, { [id]: { name } }
// (lib/procedures.js groupOf()). The name is what the group's row is called, so two groups can't share one.
function groupsErrors(groups) {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return ['library.json groups must map a group’s id to { name }'];
  const errors = [];
  const seen = new Map();
  for (const [id, g] of Object.entries(groups)) {
    const at = `library.json groups.${id.slice(0, 40)}`;
    if (!isGroupId(id)) errors.push(`${at}: a group's id is 1 to 40 letters, digits, - or _`);
    else if (!g || typeof g !== 'object' || Array.isArray(g) || typeof g.name !== 'string' || !g.name.trim()) errors.push(`${at} must have a name`);
    else if (!groupName(g)) errors.push(`${at}'s name is over ${MAX_GROUP_NAME} characters`);
    else {
      const key = g.name.trim().toLowerCase();
      if (seen.has(key)) errors.push(`${at} has the same name as groups.${seen.get(key)}, ${JSON.stringify(g.name.trim())}: each group needs its own`);
      else seen.set(key, id);
    }
  }
  return errors;
}

// older: the older formats the library still publishes, { [format]: folder }, each folder holding a whole library
// in that format with its own library.json. A folder is a relative path ending in /, such as older/1/.
const OLDER_DIR = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*\/$/;
const olderOk = (older) => older && typeof older === 'object' && !Array.isArray(older)
  && Object.entries(older).every(([n, dir]) => /^[1-9]\d{0,3}$/.test(n) && typeof dir === 'string' && OLDER_DIR.test(dir) && !dir.split('/').includes('..'));

/**
 * Which of the library's formats to read: its own (dir '') when this version reads it, or the newest older one it
 * does. A manifest with no format is read as it is: each file's own version is still checked (indexLibrary()).
 * Resolves { dir } or throws why none can be read.
 */
export function pickFormat(m, reads = LIBRARY_FORMAT) {
  if (m.format === undefined || m.format <= reads) return { dir: '' };
  const usable = Object.entries(m.older || {}).map(([n, dir]) => [Number(n), dir]).filter(([n]) => n <= reads).sort((a, b) => b[0] - a[0]);
  if (usable.length) return { dir: usable[0][1], format: usable[0][0] };
  throw new Error(`The library needs a newer Power Loader: it is in format ${m.format}, and this version reads up to format ${reads}. Update Power Loader (Firefox: Add-ons, Check for updates).`);
}

export function validateManifest(m) {
  const errors = [];
  if (!m || typeof m !== 'object') return ['library.json is not a JSON object'];
  if (m.schema !== 'powerloader-library/1') errors.push('library.json has an unknown schema');
  // commit is optional, and only read from a library on a git host Power Loader has no API for (libraryHost()).
  if (m.commit !== undefined && (typeof m.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(m.commit))) errors.push('library.json commit must be 7 to 40 hex digits');
  if (!Array.isArray(m.files) || !m.files.length) errors.push('library.json lists no files');
  else if (m.files.length > MAX_FILES) errors.push(`library.json lists ${m.files.length} files: at most ${MAX_FILES}`);
  else for (const f of m.files) if (!safePath(f?.path) || !/^[0-9a-f]{64}$/.test(f?.sha256 || '')) errors.push(`library.json has a bad entry: ${String(f?.path).slice(0, 80)}`);
  if (m.history !== undefined && (typeof m.history !== 'object' || Array.isArray(m.history))) errors.push('library.json history must map paths to versions');
  if (m.approvedHosts !== undefined && !(Array.isArray(m.approvedHosts) && m.approvedHosts.every((h) => typeof h === 'string'))) errors.push('library.json approvedHosts must be a list of hosts');
  if (m.format !== undefined && !(Number.isInteger(m.format) && m.format >= 1)) errors.push('library.json format must be a whole number from 1');
  if (m.older !== undefined && !olderOk(m.older)) errors.push('library.json older must map a format to its folder, such as { "1": "older/1/" }');
  if (m.sources !== undefined) errors.push(...sourcesErrors(m.sources));
  if (m.groups !== undefined) errors.push(...groupsErrors(m.groups));
  return errors;
}

// A file over MAX_FILE: refused, unless the caller leaves it out (a procedure or note, never the rest), when
// get() resolves { tooLarge: bytes }, still to be checked against its hash.
const TOO_LARGE = `The file is over ${MAX_FILE} bytes`;

// allowedAs: the address checked against the allowed patterns in place of url (GitLab's API, checked as the library).
async function get(url, cfg, fetchFn, { leaveOut = false, allowedAs = url } = {}) {
  if (cfg.allowed) checkAllowed({ values: { allowed: { 'library.baseUrl': cfg.allowed } } }, 'library.baseUrl', allowedAs);
  const headers = cfg.auth === 'token' && cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {};
  let res;
  try {
    res = await fetchFn(url, { headers, credentials: cfg.auth === 'cookies' ? 'include' : 'omit', cache: 'no-store', redirect: 'error' });
  } catch {
    throw new Error('Couldn’t reach the library. Check the address and your connection.');
  }
  // Redirects may only stay on the library's own host.
  if (res.url && new URL(res.url).host !== new URL(url).host) throw new Error('The library redirected to another host, which isn’t allowed');
  if (res.status === 401 || res.status === 403) throw new Error(`The library refused access (HTTP ${res.status}). Ask IT to check the library sign-in.`);
  if (!res.ok) throw new Error(`The library returned HTTP ${res.status} for ${new URL(url).pathname.split('/').pop()}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_FILE) {
    if (leaveOut) return { tooLarge: new Uint8Array(buf) };
    throw new Error('A library file is too large');
  }
  return new Uint8Array(buf);
}

/**
 * Fetch, check and validate one commit of the library. Resolves the stored set; rejects without
 * changing anything when a file is missing, has the wrong hash or fails validation.
 * have: the set already held. When the manifest names its commit, resolves { unchanged: true, commit } after
 * fetching only library.json; otherwise a file whose hash is the same as the held copy's isn't fetched again.
 */
export async function fetchLibrary(cfg, { fetchFn = globalThis.fetch, now = new Date(), have = null } = {}) {
  if (!cfg.baseUrl) throw new Error('Enter the library address');
  const host = libraryHost(cfg.baseUrl, cfg.host);
  const hasRef = String(cfg.baseUrl).includes('{ref}');
  // GitLab: the branch's head (or the pinned commit), and everything read at it.
  const head = host === 'gitlab' ? (cfg.pinCommit ? { commit: cfg.pinCommit, title: '' } : await gitlabHead(cfg, fetchFn)) : null;
  const ref = head?.commit || cfg.pinCommit || cfg.branch;
  const readManifest = async (at) => {
    const bytes = await get(libraryUrl(cfg.baseUrl, ref, `${at}library.json`), cfg, fetchFn);
    let m;
    try { m = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error(`${at}library.json isn’t valid JSON`); }
    const errors = validateManifest(m);
    if (errors.length) throw new Error(at ? `${at}: ${errors[0]}` : errors[0]);
    return m;
  };
  let manifest = await readManifest('');
  // The newest format this version reads: the library's own, or an older one it keeps beside it.
  const { dir, format } = pickFormat(manifest);
  if (dir) {
    manifest = await readManifest(dir);
    if (manifest.format !== undefined && manifest.format !== format) throw new Error(`${dir}library.json is in format ${manifest.format}, not ${format}`);
  }
  // The commit the files are read at, and the one the set is known by.
  let at, commit;
  if (head) [at, commit] = [head.commit, shortCommit(head.commit)];
  else if (hasRef && cfg.pinCommit) [at, commit] = [cfg.pinCommit, cfg.pinCommit];
  else if (hasRef && manifest.commit) [at, commit] = [manifest.commit, manifest.commit];
  else [at, commit] = [ref, await contentCommit(manifest)];
  // Pinned on a web server, which serves only what it has: refused unless that is the pinned commit.
  const same = (a, b) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
  if (cfg.pinCommit && !hasRef && !same(commit, cfg.pinCommit) && !same(manifest.commit, cfg.pinCommit)) {
    throw new Error(`The library is pinned to ${cfg.pinCommit} by policy, but the server offered ${commit}`);
  }
  // The same commit is unchanged, unless a text file is held as another version kept it: then it is fetched again.
  const keptAsThis = have?.files && Object.entries(have.files).every(([p, v]) => !isTextPath(p) || heldAsKept(p, v));
  // The same commit in another format (Power Loader was updated, and reads a newer one) is fetched again.
  if (keptAsThis && have.commit === commit && (have.dir || '') === dir) return { unchanged: true, commit };
  const held = new Map((have?.files && Array.isArray(have.manifest?.files) ? have.manifest.files : []).map((f) => [f.path, f.sha256]));
  const files = {};
  // Why a procedure or note held as null was left out, for indexLibrary() to report.
  const skipped = {};
  for (const f of manifest.files) {
    // Checked against its hash when it was fetched, and the hash is the same: the held copy is this file, if it
    // is held as this version keeps it (text for procedures/ and context/, parsed JSON for the rest).
    // One left out for its size is fetched again, to check it: it is never reused.
    const tooLargeBefore = have?.skipped && Object.hasOwn(have.skipped, f.path) && have.skipped[f.path] === TOO_LARGE;
    if (held.get(f.path) === f.sha256 && heldAsKept(f.path, have.files[f.path]) && !tooLargeBefore) {
      files[f.path] = have.files[f.path];
      if (files[f.path] === null && have.skipped && Object.hasOwn(have.skipped, f.path)) skipped[f.path] = have.skipped[f.path];
      continue;
    }
    // From the one commit, so a push during the sync can't mix two versions. A procedure or note
    // too large to fetch is left out, as one that is too large to use is; a file that is missing still refuses it.
    const got = await get(libraryUrl(cfg.baseUrl, at, `${dir}${f.path}`), cfg, fetchFn, { leaveOut: isTextPath(f.path) });
    const bytes = got.tooLarge || got;
    if (await sha256Hex(bytes) !== f.sha256) throw new Error(`${f.path} doesn’t match the library manifest (wrong hash)`);
    if (got.tooLarge) { files[f.path] = null; skipped[f.path] = TOO_LARGE; continue; }
    // Procedures and context notes are kept as text: a procedure is read with its own size check (indexLibrary()).
    // One that isn't UTF-8 is kept as null, which indexLibrary() reports and leaves out: it doesn't stop the sync.
    if (isTextPath(f.path)) {
      try { files[f.path] = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { files[f.path] = null; skipped[f.path] = 'The file isn’t UTF-8 text'; }
    } else {
      try { files[f.path] = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error(`${f.path} isn’t valid JSON`); }
    }
  }
  const set = { commit, message: String(manifest.message || head?.title || '').slice(0, 200), syncedAt: now.toISOString(), manifest: { ...manifest }, files, ...(dir ? { dir } : {}), ...(Object.keys(skipped).length ? { skipped } : {}) };
  const lib = indexLibrary(set);
  if (lib.problems.length) {
    const p = lib.problems[0];
    throw new Error(`${p.path} failed validation: ${p.errors[0]}${lib.problems.length > 1 ? ` (and ${lib.problems.length - 1} more)` : ''}`);
  }
  return set;
}

// Keep the current set, the previous one (last known good) and whatever the active case is pinned to.
export function pruneSets(state, caseCommit) {
  const keep = new Set([state.current, state.previous, caseCommit].filter(Boolean));
  state.sets = Object.fromEntries(Object.entries(state.sets || {}).filter(([commit]) => keep.has(commit)));
  return state;
}

// A timed sync that fails says nothing to the caseworker until the library has been out of date this long.
export const STALE_MS = 24 * 3600_000;

/** Should a failed sync be shown? Always after the caseworker asked for it; after a timed one, once it's stale. */
export function syncFailureShown(state, now = Date.now()) {
  const last = state?.lastSync;
  if (!last || last.ok) return false;
  if (!last.auto) return true;
  const good = state.lastGood || state.sets?.[state.current]?.syncedAt;
  return !good || now - Date.parse(good) > STALE_MS;
}

/**
 * Sync now. Resolves { ok, commit, changed, error? }. auto: a timed sync (at start, on the alarm, when the sidebar
 * opens), which fetches only library.json when the commit is held and only changed files otherwise, and whose
 * failure is recorded without a message until the library is a day out of date.
 */
export async function syncLibrary({ fetchFn, now = new Date(), auto = false } = {}) {
  const cfg = await libraryConfig();
  const { library: held } = await browser.storage.local.get('library');
  let set;
  try {
    // A timed sync fetches only what changed; Sync now (and the readiness check) fetches and checks every file.
    set = await fetchLibrary(cfg, { fetchFn, now, have: auto ? held?.sets?.[held.current] || null : null });
  } catch (e) {
    const error = e.message || String(e);
    void recordFailure('library-sync');
    await mutateStorage(({ library }) => ({ patch: { library: { sets: {}, ...library, lastSync: { at: now.toISOString(), ok: false, error, ...(auto ? { auto } : {}) } } } }), ['library']);
    return { ok: false, error };
  }
  if (set.unchanged) {
    return mutateStorage(({ library }) => {
      const state = { sets: {}, ...(library || {}) };
      // Another sync may have moved on meanwhile: only the commit it checked is confirmed.
      if (state.current !== set.commit) return { result: { ok: true, commit: state.current, changed: false } };
      state.lastSync = { at: now.toISOString(), ok: true, commit: set.commit };
      state.lastGood = now.toISOString();
      return { patch: { library: state }, result: { ok: true, commit: set.commit, changed: false } };
    }, ['library']);
  }
  return mutateStorage(({ library, case: c }) => {
    const state = { sets: {}, ...(library || {}) };
    const changed = state.current !== set.commit;
    if (changed) state.previous = state.current || null;
    state.sets = { ...state.sets, [set.commit]: set };
    state.current = set.commit;
    state.lastSync = { at: now.toISOString(), ok: true, commit: set.commit };
    state.lastGood = now.toISOString();
    pruneSets(state, c?.library?.commit);
    return { patch: { library: state }, result: { ok: true, commit: set.commit, changed } };
  }, ['library', 'case']);
}
