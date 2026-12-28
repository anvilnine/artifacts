// Projects: the one grouping label an artifact carries, which can be a path of up to four
// segments (`Acme/Website/Q4`), plus a small registry so a project can exist before anything is
// in it. A value with no `/` is a top-level project exactly as it always was, so stored data
// needs no migration, and matching stays exact and case-sensitive.
//
// The registry is a reserved root key next to config.json, for the same reasons: a single
// segment never collides with a slug (slugs forbid `.`), listMetas only matches
// `<slug>/meta.json`, and nothing is written until someone creates a project.

import { randomUUID } from 'node:crypto';
import { ApiError } from './errors.js';

// One segment: Unicode letters/digits, spaces, and - _ . , & + ( ) ' as in the names of clients, bounded, starting with a letter or
// digit. Internal whitespace is collapsed on input. Same rule a whole project used to follow.
export const PROJECT_SEGMENT_RE = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._,&+()'\u2019-]{0,63}$/u;
export const MAX_PROJECT_DEPTH = 4;
export const MAX_PROJECT_LEN = 200;
// A ceiling on registered paths, so one key cannot grow the registry object without bound.
export const MAX_REGISTERED_PROJECTS = 1000;
// Combining marks in a row. Real scripts stack two or three; a run longer than this is a
// "zalgo" name that draws over the rows around it.
export const MAX_COMBINING_RUN = 4;
const COMBINING_RUN_RE = new RegExp(`\\p{M}{${MAX_COMBINING_RUN + 1},}`, 'u');
// How many times a rename re-lists and moves what was published into the old path meanwhile.
const RENAME_PASSES = 5;

const REGISTRY_KEY = 'projects.json';

// Returns the normalized path, or '' to clear it. null/'' both mean clear. Stored in NFC, so
// `Caf\u00e9` and `Cafe\u0301` (which look identical) are one folder, not two.
export function parseProject(value) {
  if (value === null) return '';
  if (typeof value !== 'string') {
    throw new ApiError(400, 'project must be a string');
  }
  if (!value.trim()) return '';
  value = value.normalize('NFC');
  if (COMBINING_RUN_RE.test(value)) {
    throw new ApiError(400, `project must not stack more than ${MAX_COMBINING_RUN} combining marks on one character`);
  }
  const segments = value.split('/').map((s) => s.trim().replace(/\s+/g, ' '));
  if (segments.some((s) => !s)) {
    throw new ApiError(400, 'project must not have an empty segment (a leading, trailing or doubled /)');
  }
  if (segments.length > MAX_PROJECT_DEPTH) {
    throw new ApiError(400, `project can be at most ${MAX_PROJECT_DEPTH} levels deep`);
  }
  if (!segments.every((s) => PROJECT_SEGMENT_RE.test(s))) {
    throw new ApiError(
      400,
      'each project segment must be 1 to 64 chars of letters, digits, spaces, and - _ . , & + ( ) and apostrophes (starting with a letter or digit), with segments joined by /',
    );
  }
  const project = segments.join('/');
  if (project.length > MAX_PROJECT_LEN) {
    throw new ApiError(400, `project must be at most ${MAX_PROJECT_LEN} chars`);
  }
  return project;
}

// A required, non-empty path for the project routes.
export function requireProjectPath(value, field = 'path') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, `${field} is required`);
  }
  return parseProject(value);
}

// The path itself and every ancestor: `A/B/C` -> [`A`, `A/B`, `A/B/C`].
export function projectAncestors(path) {
  const parts = path.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

// At the path or anywhere under it. `Acme2` is not under `Acme`.
export function atOrUnder(project, path) {
  return typeof project === 'string' && (project === path || project.startsWith(`${path}/`));
}

// Moves `project` from under `from` to under `to`, or returns it unchanged when it is elsewhere.
export function rewritePrefix(project, from, to) {
  if (!atOrUnder(project, from)) return project;
  const moved = to + project.slice(from.length);
  // A later pass would move this path again as if it had just arrived.
  if (atOrUnder(moved, from)) {
    throw new ApiError(400, `moving "${from}" to "${to}" would leave "${moved}" in the source project`);
  }
  return moved;
}

// Segment by segment, so a parent sorts straight before its children and a tree can be read off
// the list in order.
function comparePaths(a, b) {
  const as = a.split('/');
  const bs = b.split('/');
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    if (as[i] !== bs[i]) return as[i].localeCompare(bs[i], 'en') || (as[i] < bs[i] ? -1 : 1);
  }
  return as.length - bs.length;
}

// [{path, count, descendants, updatedAt}] over registered paths, every path an artifact uses,
// and every ancestor of either.
export function projectListing(registered, artifacts) {
  const rows = new Map();
  const row = (path) => {
    if (!rows.has(path)) rows.set(path, { path, count: 0, descendants: 0, updatedAt: null });
    return rows.get(path);
  };
  for (const path of registered) for (const p of projectAncestors(path)) row(p);
  for (const a of artifacts) {
    if (!a.project) continue;
    const chain = projectAncestors(a.project);
    row(a.project).count += 1;
    for (const p of chain) {
      const r = row(p);
      r.descendants += 1;
      if (a.updatedAt && (!r.updatedAt || a.updatedAt > r.updatedAt)) r.updatedAt = a.updatedAt;
    }
  }
  return [...rows.values()].sort((x, y) => comparePaths(x.path, y.path));
}

// The registered paths, read fresh on every call so two replicas over one store agree. A value
// this build would refuse is skipped rather than fatal, the way a bad config field is.
export function createProjectRegistry(storage) {
  let chain = Promise.resolve();

  async function load() {
    const buf = await storage.getBuffer(REGISTRY_KEY);
    if (!buf) return {};
    let raw;
    try {
      raw = JSON.parse(buf.toString('utf8'));
    } catch {
      console.warn(`${REGISTRY_KEY} is not valid JSON. Treating the project registry as empty.`);
      return {};
    }
    return raw ?? {};
  }

  async function read() {
    const raw = await load();
    const out = new Set();
    for (const p of Array.isArray(raw?.paths) ? raw.paths : []) {
      try {
        const path = parseProject(p);
        if (path) out.add(path);
      } catch {
        // skipped: a hand-edited entry this build refuses
      }
    }
    return [...out];
  }

  async function sharedProjects() {
    const { shared } = await load();
    return new Map(Array.isArray(shared) ? shared.filter((entry) =>
      Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') : []);
  }

  async function write(paths, { clear, shared = null } = {}) {
    shared ??= await sharedProjects();
    if (clear) {
      for (const path of shared.keys()) if (atOrUnder(path, clear)) shared.delete(path);
    }
    const sorted = [...new Set(paths)].sort(comparePaths);
    await storage.put(REGISTRY_KEY, JSON.stringify({ paths: sorted, shared: [...shared] }, null, 2), {
      contentType: 'application/json',
    });
    await storage.flush?.();
  }

  // One project change at a time in this process. A rename holds it across every artifact it
  // moves, so a create or delete cannot land in the middle.
  function serialize(run) {
    const next = chain.then(run);
    chain = next.then(() => {}, () => {});
    return next;
  }

  return { read, write, serialize, sharedProjects };
}

// Project writes, given the registry and a way to reach the artifacts. `artifacts()` returns
// every meta; `moveArtifact(slug, from, to)` rewrites one artifact's project inside its write
// chain and returns true when it moved. `listed(since, refresh)` gives the same metas for a read that
// changes nothing, `since` being when the request arrived and `refresh` saying it is the dashboard's
// background refresh. It returns the same array for the same list, so a listing is kept with it.
export function createProjects({ registry, artifacts, listed = artifacts, moveArtifact }) {
  const made = new WeakMap();
  // A shared project says so, so a screen can warn before a file moves into it.
  async function list(since, refresh = false) {
    const [registered, shared] = [await registry.read(), await registry.sharedProjects()];
    const metas = await listed(since, refresh);
    const key = JSON.stringify([registered, [...shared]]);
    const known = made.get(metas);
    if (known?.key === key) return known.rows;
    const rows = projectListing(registered, metas).map((row) => (shared.has(row.path) ? { ...row, access: 'shared' } : row));
    made.set(metas, { key, rows });
    return rows;
  }

  function setAccess(value, access) {
    const path = requireProjectPath(value);
    if (access !== 'shared' && access !== 'separate') throw new ApiError(400, 'access must be shared or separate');
    return registry.serialize(async () => {
      const registered = await registry.read();
      if (!projectListing(registered, await artifacts()).some((row) => row.path === path)) {
        throw new ApiError(404, `project "${path}" not found`);
      }
      const shared = await registry.sharedProjects();
      if (access === 'separate') shared.delete(path);
      else if (!shared.has(path)) {
        // Keep the policy visible and removable even after the last member leaves.
        if (!registered.includes(path)) {
          if (registered.length >= MAX_REGISTERED_PROJECTS) throw new ApiError(400, 'project registry is full');
          registered.push(path);
        }
        shared.set(path, randomUUID());
      }
      await registry.write(registered, { shared });
      return { path, access };
    });
  }

  function create(value) {
    const path = requireProjectPath(value);
    return registry.serialize(async () => {
      const registered = await registry.read();
      const listing = projectListing(registered, await artifacts());
      if (listing.some((r) => r.path === path)) {
        throw new ApiError(409, `project "${path}" already exists`, 'name_taken');
      }
      const next = new Set([...registered, ...projectAncestors(path)]);
      if (next.size > MAX_REGISTERED_PROJECTS) {
        throw new ApiError(400, `at most ${MAX_REGISTERED_PROJECTS} empty projects can be registered`);
      }
      await registry.write([...next]);
      return { path };
    });
  }

  // `merge` lets `to` exist already: the moved artifacts and sub-projects join it. That is also
  // how a rename that stopped part way (a storage error mid-loop) is finished: run it again.
  function rename(fromValue, toValue, { merge = false } = {}) {
    const from = requireProjectPath(fromValue, 'from');
    const to = requireProjectPath(toValue, 'to');
    if (atOrUnder(to, from)) {
      throw new ApiError(400, `cannot move project "${from}" into itself or one of its own sub-projects`);
    }
    return registry.serialize(async () => {
      const registered = await registry.read();
      let metas = await artifacts();
      const listing = projectListing(registered, metas);
      if (!listing.some((r) => r.path === from)) {
        throw new ApiError(404, `project "${from}" not found`);
      }
      if (!merge && listing.some((r) => r.path === to)) {
        throw new ApiError(409, `project "${to}" already exists; pass merge: true to move into it`, 'name_taken');
      }
      // Every path the move produces has to be one this build accepts, checked before anything
      // is written: moving `A` (holding `A/B/C/D`) under `X/Y` would make a fifth level.
      for (const r of listing) {
        if (!atOrUnder(r.path, from)) continue;
        const moved = rewritePrefix(r.path, from, to);
        try {
          parseProject(moved);
        } catch (err) {
          throw new ApiError(400, `moving "${from}" to "${to}" would make "${moved}": ${err.message}`);
        }
      }
      // A publish is not serialized against this chain, so one can land under `from` while the
      // move runs. Re-list and move again until a pass finds nothing left, so the answer does not
      // claim a move that left an artifact behind.
      let moved = 0;
      for (let pass = 0; pass < RENAME_PASSES; pass++) {
        const left = metas.filter((m) => atOrUnder(m.project, from));
        if (!left.length) break;
        for (const meta of left) {
          if (await moveArtifact(meta.slug, from, to)) moved += 1;
        }
        metas = await artifacts();
      }
      const next = registered.map((p) => rewritePrefix(p, from, to));
      await registry.write([...next, ...projectAncestors(to)], { clear: from });
      const stragglers = metas.filter((m) => atOrUnder(m.project, from)).length;
      if (stragglers) {
        throw new ApiError(
          409,
          `moved ${moved} artifact${moved === 1 ? '' : 's'}, but ${stragglers} kept arriving under "${from}"; ` +
            'run the rename again with merge: true to finish it',
          'changed_elsewhere',
        );
      }
      return { from, to, artifacts: moved };
    });
  }

  function remove(value) {
    const path = requireProjectPath(value);
    return registry.serialize(async () => {
      const registered = await registry.read();
      const listing = projectListing(registered, await artifacts());
      const row = listing.find((r) => r.path === path);
      if (!row) throw new ApiError(404, `project "${path}" not found`);
      if (row.descendants > 0) {
        const n = row.descendants;
        throw new ApiError(409, `project "${path}" is not empty: ${n} artifact${n === 1 ? '' : 's'} at or under it`, 'project_not_empty');
      }
      await registry.write(registered.filter((p) => !atOrUnder(p, path)), { clear: path });
      return { deleted: path };
    });
  }

  return { list, create, rename, remove, setAccess };
}
