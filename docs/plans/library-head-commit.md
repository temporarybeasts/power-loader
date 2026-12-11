# The library's commit from the git host

## The problem

`library.json` named the commit it was published at, and a sync read every file at that commit. A file can't
name the commit it is in. On a library kept in GitLab, CI either leaves `commit` stale (files then come from an
older commit than the manifest listing them: a new file 404s or fails its hash) or commits twice. The demo never
saw it: its address has no `{ref}`, so the commit was only a name.

## What changed

`lib/library-sync.js` finds the commit by where the library is (`library.host`, policy, default `auto`):

- **`gitlab`** (auto for a raw-file address, `…/group/project/-/raw/{ref}/`): GitLab's API on the same host,
  `GET /api/v4/projects/:path/repository/branches/:branch`, gives the head. `library.json` and every file are read
  at it, so a push during a sync can't mix two commits. The set is known by the head's first 8 hex digits, as
  GitLab shows it. Same sign-in as the files (`Bearer` token or the session cookie); the API address is checked
  against `allowed.library.baseUrl` as the library's own. A pinned commit skips the API. `library.json`'s
  `commit` is ignored.
- **`files`**, anything else:
  - with `{ref}` in the address (a git host with no API support): the commit `library.json` names, as before; a
    pinned commit reads everything at the pin.
  - without `{ref}` (a plain web server, the demo): a commit made from the manifest's file list
    (`contentCommit()`), the one `tools/build-demo-library.mjs` writes, so the demo's commit doesn't change.

`commit` in `library.json` is now optional.

## Rolling out

Released versions refuse a `library.json` with no `commit`. Libraries, the demo's included, keep writing it until
the oldest supported version has this change; then the demo's build drops it.

Held sets were known by `library.json`'s 7-digit commit. The first sync after the update sees GitLab's head as a
new commit, reusing every file whose hash is the same. Cases pinned to the old key keep their set.

## Not yet

- GitHub: the API is on another host (`api.github.com`), so host permissions, `allowed` patterns and org builds'
  `connect-src` need an exception, and unauthenticated calls are limited to 60 an hour per IP address (one office
  behind NAT).
- GitLab served from a folder (`https://host/gitlab/…`): the folder can't be told from the group. It would need
  an explicit API address.
- A timed sync at the same head still reads `library.json`. It could stop after the API call, if the held set
  kept the top manifest's format (the held manifest may be an older format's).
