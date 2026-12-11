// Writes demo/library/library.json: the manifest a real library repo's CI would publish at each
// commit, listing every file with its SHA-256 (JSON files, and the notes under context/), and the library's
// format (extension/lib/schemas.js): the lowest that holds every file. Older formats the library still publishes
// are whole libraries under older/<format>/, each with its own manifest, named in the root's `older`.
//   node tools/build-demo-library.mjs                  write the flows and every manifest
//   node tools/build-demo-library.mjs --check          fail if any is out of date
//   node tools/build-demo-library.mjs --freeze <ref>   keep the library as it was at a git ref (a tag, say) as an
//                                                      older format: before a change makes a new format
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatOf, schemasIn } from '../extension/lib/schemas.js';

export const root = fileURLToPath(new URL('../demo/library/', import.meta.url));
// Where older formats are kept, in a library's own folder.
export const OLDER = 'older';

async function walk(dir, top = dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    // Older formats are libraries of their own.
    if (entry.isDirectory() && dir === top && entry.name === OLDER) continue;
    if (entry.isDirectory()) out.push(...await walk(full, top));
    else if (entry.name.endsWith('.json') || (/\.(?:md|txt)$/.test(entry.name) && path.relative(top, full).startsWith(`context${path.sep}`))) out.push(full);
  }
  return out;
}

/** The format a library folder is in: the lowest that holds every file's schema (procedures are JSON as text). */
export async function libraryFormat(dir) {
  const schemas = new Set();
  for (const full of await walk(dir)) {
    if (!full.endsWith('.json') || (path.basename(full) === 'library.json' && path.resolve(path.dirname(full)) === path.resolve(dir))) continue;
    schemasIn(JSON.parse(await fs.readFile(full, 'utf8')), schemas);
  }
  const format = formatOf(schemas);
  if (format === null) throw new Error(`${dir}: a file's schema is newer than any format extension/lib/schemas.js lists (${[...schemas].join(', ')})`);
  return format;
}

/** The older formats a library folder keeps, { [format]: 'older/<format>/' }: each folder under older/ named by its format. */
export async function olderFormats(dir) {
  const names = await fs.readdir(path.join(dir, OLDER)).catch(() => []);
  const older = {};
  for (const name of names.sort((a, b) => a - b)) {
    if (!/^[1-9]\d*$/.test(name)) throw new Error(`${path.join(dir, OLDER, name)}: a folder under ${OLDER}/ is named by its format`);
    const format = await libraryFormat(path.join(dir, OLDER, name));
    if (format !== Number(name)) throw new Error(`${path.join(dir, OLDER, name)} holds a library in format ${format}, not ${name}`);
    older[name] = `${OLDER}/${name}/`;
  }
  return older;
}

// `dir` and `approvedHosts` let tools/build-site.mjs build the copy hosted at powerloader.surprisingly.ltd/demo/.
export async function buildManifest({ dir = root, approvedHosts = ['localhost:8787', '127.0.0.1:8787'], top = true } = {}) {
  const files = [];
  for (const full of (await walk(dir)).sort()) {
    const rel = path.relative(dir, full).split(path.sep).join('/');
    if (rel === 'library.json') continue;
    files.push({ path: rel, sha256: createHash('sha256').update(await fs.readFile(full)).digest('hex') });
  }
  const format = await libraryFormat(dir);
  const older = top ? await olderFormats(dir) : {};
  for (const n of Object.keys(older)) if (Number(n) >= format) throw new Error(`${dir}: ${older[n]} isn't older than the library's own format, ${format}`);
  // A static demo has no git history, so the "commit" is derived from the contents, as lib/library-sync.js
  // contentCommit() derives it. Versions before library.host read it from here, so it stays until they're unsupported.
  const commit = createHash('sha256').update(files.map((f) => `${f.path}:${f.sha256}`).join('\n')).digest('hex').slice(0, 7);
  return {
    schema: 'powerloader-library/1',
    format,
    ...(Object.keys(older).length ? { older } : {}),
    commit,
    message: 'Demo library for the fictional Northshire pages',
    approvedHosts,
    // The source the demo's procedures come from (procedures/northshire-handbook/): the Build tab is named after it.
    sources: { 'northshire-handbook': { name: 'Northshire Handbook' } },
    files,
    // A real library's CI writes this from git log; the demo has a short made-up history.
    history: {
      'profiles/pages/cm/client-record.json': [
        { version: 'v3', commit: '9b1e044', date: '2026-08-12', message: 'Read preferred language' },
        { version: 'v2', commit: '51c7a2d', date: '2026-03-03', message: 'New Case Manager layout' },
        { version: 'v1', commit: '0d4f1aa', date: '2026-01-09', message: 'First version' },
      ],
      'profiles/fill/dhp.json': [
        { version: 'v2', commit: 'c3a91f0', date: '2026-10-16', message: 'Add weekly income' },
        { version: 'v1', commit: '7e20b5c', date: '2026-05-20', message: 'First version' },
      ],
    },
  };
}

/**
 * The flows the demo library carries (flows/…), from the same definitions as the site's downloads
 * (tools/build-demo-flows.mjs), made from the library's other files.
 */
export async function demoLibraryFlows(dir = root) {
  await import('../extension/lib/extract.js');
  await import('../extension/lib/locators.js');
  const { indexLibrary, isTextPath } = await import('../extension/lib/library.js');
  const { libraryFlowFiles } = await import('./build-demo-flows.mjs');
  const manifest = await buildManifest({ dir });
  // The flows are made from the library's forms, profiles and fields: not its flows, procedures or context.
  const own = manifest.files.filter((f) => !f.path.startsWith('flows/') && !isTextPath(f.path));
  const files = {};
  for (const f of own) files[f.path] = JSON.parse(await fs.readFile(path.join(dir, f.path), 'utf8'));
  // The flows' own commit is that of the files they're made from, so writing them doesn't change them.
  const commit = createHash('sha256').update(own.map((f) => `${f.path}:${f.sha256}`).join('\n')).digest('hex').slice(0, 7);
  const lib = indexLibrary({ commit, files }, { ...manifest, commit, files: own });
  if (lib.problems.length) throw new Error(`Demo library problems: ${JSON.stringify(lib.problems)}`);
  return libraryFlowFiles(lib);
}

/** Every manifest a library folder publishes, { [path under dir]: manifest }: its own and each older format's. */
export async function buildManifests({ dir = root, approvedHosts } = {}) {
  const out = { 'library.json': await buildManifest({ dir, approvedHosts }) };
  for (const sub of Object.values(out['library.json'].older || {})) out[`${sub}library.json`] = await buildManifest({ dir: path.join(dir, sub), approvedHosts, top: false });
  return out;
}

/** Write every manifest a library folder publishes (buildManifests()). Resolves the root's. */
export async function writeManifests(opts = {}) {
  const all = await buildManifests(opts);
  for (const [rel, m] of Object.entries(all)) await fs.writeFile(path.join(opts.dir || root, rel), `${JSON.stringify(m, null, 2)}\n`);
  return all['library.json'];
}

/**
 * Keep the library as it was at a git ref as an older format, under older/<its format>/: run before a change that
 * makes a new format, on the last release's tag, so the versions that read only the older format still have it.
 */
export async function freeze(ref, dir = root) {
  const rel = path.relative(fileURLToPath(new URL('..', import.meta.url)), dir).split(path.sep).join('/');
  const tmp = await fs.mkdtemp(path.join(dir, '..', '.freeze-'));
  try {
    const tar = execFileSync('git', ['archive', '--format=tar', ref, rel], { cwd: fileURLToPath(new URL('..', import.meta.url)), maxBuffer: 256 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', tmp], { input: tar });
    const frozen = path.join(tmp, rel);
    // A library frozen from a ref that kept older formats itself: those stay where they are.
    await fs.rm(path.join(frozen, OLDER), { recursive: true, force: true });
    const format = await libraryFormat(frozen);
    const current = await libraryFormat(dir);
    if (format >= current) throw new Error(`${ref}'s library is in format ${format}, and so is this one (${current}): there is nothing older to keep`);
    const to = path.join(dir, OLDER, String(format));
    if (await fs.stat(to).catch(() => null)) throw new Error(`${path.relative(process.cwd(), to)} is already kept: remove it first to freeze it again`);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.cp(frozen, to, { recursive: true });
    return { format, to };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--freeze');
  if (at !== -1) {
    const { format, to } = await freeze(process.argv[at + 1] || 'HEAD');
    process.stdout.write(`Kept format ${format} in ${path.relative(process.cwd(), to)}\n`);
  }
  const flows = await demoLibraryFlows();
  const target = path.join(root, 'library.json');
  if (process.argv.includes('--check')) {
    const stale = [];
    for (const [rel, text] of Object.entries(flows)) if ((await fs.readFile(path.join(root, rel), 'utf8').catch(() => '')) !== text) stale.push(rel);
    for (const [rel, m] of Object.entries(await buildManifests())) {
      if ((await fs.readFile(path.join(root, rel), 'utf8').catch(() => '')) !== `${JSON.stringify(m, null, 2)}\n`) stale.push(rel);
    }
    if (stale.length) { process.stderr.write(`demo/library is out of date${stale.length ? ` (${stale.join(', ')})` : ''}: run node tools/build-demo-library.mjs\n`); process.exitCode = 1; }
  } else {
    await fs.rm(path.join(root, 'flows'), { recursive: true, force: true });
    await fs.mkdir(path.join(root, 'flows'), { recursive: true });
    for (const [rel, text] of Object.entries(flows)) await fs.writeFile(path.join(root, rel), text);
    await writeManifests();
    process.stdout.write(`Wrote ${Object.keys(flows).length} flows and ${target}\n`);
  }
}
