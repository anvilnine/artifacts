import { randomUUID } from 'node:crypto';
import { appBuildFiles, SOURCE_EXT } from './artifact-files.js';
import { appInfo, fileStem, isAppType } from './app-build.js';
import { DESKTOP_PLATFORMS } from './app-types.js';
import { compareText } from './compare.js';
import { ApiError } from './errors.js';
import { recordSize } from './limits.js';
import { contentRevision, readSource, readStored, rejectUnsupportedRevision, RevisionConflict } from './revision.js';

const MAX_VERSIONS = 10;
const validLimit = n => Number.isInteger(n) && n >= 1 && n <= MAX_VERSIONS;
const versionKey = (slug, id) => `${slug}/versions/${id}`;

// History contains only content. Access, keys, expiry and sharing settings stay on the live record.
export function versionList(meta) {
  const limit = validLimit(meta.versionLimit) ? meta.versionLimit : MAX_VERSIONS;
  const versions = (Array.isArray(meta.versions) ? meta.versions : [])
    .filter(v => v && typeof v.id === 'string' && /^[0-9a-f-]{36}$/.test(v.id)
      && typeof v.type === 'string' && Object.hasOwn(SOURCE_EXT, v.type)
      && typeof v.updatedAt === 'string' && Number.isSafeInteger(v.size) && v.size >= 0)
    .map(({ id, type, size, updatedAt, releaseNotes, revision, fileTitle }) => ({
      ...(fileStem(`${fileTitle}.x`) && typeof fileTitle === 'string' && { fileTitle: fileStem(`${fileTitle}.x`) }),
      id, type, size, updatedAt, ...(typeof revision === 'string' && { revision }), ...(typeof releaseNotes === 'string' && { releaseNotes }),
    }));
  return { limit, versions };
}

export async function readVersion(storage, meta, id, preview = false) {
  const version = versionList(meta).versions.find(v => v.id === id);
  if (!version) throw new ApiError(404, 'version not found');
  const binary = version.type === 'pdf' || isAppType(version.type);
  if (preview && binary) return { ...version, excerpt: null };
  const bytes = await storage.getBuffer(versionKey(meta.slug, id));
  if (!bytes || bytes.length !== version.size) throw new ApiError(409, 'version content unavailable', 'source_missing');
  if (preview) return { ...version, excerpt: bytes.toString('utf8', 0, 4096) };
  return { type: version.type, bytes, releaseNotes: version.releaseNotes, fileTitle: version.fileTitle };
}

// What restoring this version would change in the live file. Reads only. `revision` is the live
// content that was compared, for the restore to send back as expectedRevision.
export async function compareVersion(storage, meta, id) {
  const version = versionList(meta).versions.find(v => v.id === id);
  if (!version) throw new ApiError(404, 'version not found');
  const live = { type: meta.type, updatedAt: meta.updatedAt };
  const out = { ...version, live, hunks: null, cut: false };
  if (isAppType(meta.type)) {
    delete out.revision; // the saved version's own, which a caller would send back as the live one
    const build = await storage.head(appBuildFiles(meta).source);
    if (build) live.size = build.size;
    return out;
  }
  const current = await readSource(storage, meta);
  if (!current) throw new ApiError(409, 'current source unavailable', 'source_missing');
  live.size = current.length;
  out.revision = contentRevision(meta.type, current);
  if (version.type !== meta.type) return out;
  const { bytes } = await readVersion(storage, meta, id);
  out.identical = current.equals(bytes);
  return version.type === 'pdf' ? out : { ...out, ...compareText(current, bytes) };
}

async function removeVersion(storage, slug, id) {
  try {
    await storage.delete(versionKey(slug, id));
  } catch (err) {
    // The live write already succeeded. Reporting failure would invite another replacement.
    console.error('Could not remove version', slug, id, err);
  }
}

const saveRecord = (storage) => (meta) => storage.put(`${meta.slug}/meta.json`, JSON.stringify(meta, null, 2), { contentType: 'application/json' });

async function commitHistory(storage, meta, limit, versions, save = saveRecord(storage)) {
  // The current file occupies one slot. Retire old objects only after their references are gone.
  meta.versions = versions.slice(0, limit - 1);
  await save(meta);
  for (const { id } of versions.slice(limit - 1)) await removeVersion(storage, meta.slug, id);
}

export async function setVersionLimit(storage, meta, limit) {
  if (!validLimit(limit)) throw new ApiError(400, 'limit must be an integer from 1 to 10');
  meta.versionLimit = limit;
  await commitHistory(storage, meta, limit, versionList(meta).versions);
  await storage.flush?.();
  return versionList(meta);
}

// The caller holds the slug's write queue. Save the previous source before overwriting its path.
// `write` gets what this adds beyond the new content, checks the room for it and runs the work. A
// revision that is out of date is refused first, so a full server still names the current one. `save`
// stores the record. `writing`, for a new version with an upload id, says so in the record before
// anything is written: `begin(kept)` stores that. `resume` is what such a write kept, when its server
// stopped after the content had landed. Then the record is all that is left to do.
export async function writeContent(storage, existing, meta, writeBody, expectedRevision, write = (added, work) => work(), save = undefined, writing = undefined) {
  const { limit, versions } = versionList(meta);
  const resume = await writing?.resume?.();
  const checkRevision = async () => {
    // The content there is what this upload wrote, so the revision it was sent against is gone.
    if (expectedRevision === undefined || resume) return undefined;
    if (!existing) throw new ApiError(400, 'expectedRevision requires an existing file');
    if (isAppType(existing.type)) rejectUnsupportedRevision(expectedRevision);
    const current = await readStored(storage, { ...existing, slug: meta.slug });
    // null says the caller saw that the source is missing. It repairs the file only while that holds.
    if (!current && expectedRevision !== null) throw new ApiError(409, 'current source unavailable', 'source_missing');
    const revision = current && contentRevision(existing.type, current);
    if (expectedRevision !== revision) throw new RevisionConflict(revision);
    return current;
  };
  const current = await checkRevision();
  let saved, bytes, kept;
  if (resume) {
    if (resume.kept && await storage.head(versionKey(meta.slug, resume.kept.id))) {
      kept = resume.kept;
      versions.unshift(kept);
    }
  } else if (existing && limit > 1 && expectedRevision !== null) {
    const { type, updatedAt, app } = existing;
    if (!Object.hasOwn(SOURCE_EXT, type)) throw new ApiError(409, 'unknown stored file type', 'record_damaged');
    const key = isAppType(type)
      ? appBuildFiles({ slug: meta.slug, type, app }).source
      : `${meta.slug}/source.${SOURCE_EXT[type]}`;
    bytes = current ?? await storage.getBuffer(key);
    if (!bytes) throw new ApiError(409, 'current source unavailable for version history', 'source_missing');
    saved = randomUUID();
    const { releaseNotes } = appInfo({ app });
    kept = {
      id: saved, type, updatedAt, size: bytes.length,
      ...(!isAppType(type) && { revision: contentRevision(type, bytes) }),
      ...(releaseNotes && { releaseNotes }),
      // A record from before file names were kept has only its title to go back to.
      ...(Object.hasOwn(DESKTOP_PLATFORMS, type) && { fileTitle: fileStem(`${app?.fileTitle}.x`) && typeof app.fileTitle === 'string' ? app.fileTitle : existing.title }),
    };
    versions.unshift(kept);
  }
  const after = { ...meta, versions: versions.slice(0, limit - 1) };
  const added = { files: saved || !existing ? 1 : 0, record: recordSize(after) - recordSize(existing) };
  await write(added, async () => {
    await checkRevision(); // it can wait here while another server writes
    // Both have to be there before the content is written over, and neither needs the other, so they run side
    // by side: on a hosted store each takes a good part of a second.
    const [begun, copied] = await Promise.allSettled([
      writing?.begin(kept),
      saved && storage.put(versionKey(meta.slug, saved), bytes, { contentType: 'application/octet-stream' }),
    ]);
    if (begun.status === 'rejected') {
      if (saved) await removeVersion(storage, meta.slug, saved);
      throw begun.reason;
    }
    if (copied.status === 'rejected') throw copied.reason;
    try {
      await writeBody();
    } catch (err) {
      // A write that may still land needs the copy to be finished later.
      if (saved && !(writing && err.unanswered)) await removeVersion(storage, meta.slug, saved);
      throw err;
    }
    await commitHistory(storage, meta, limit, versions, save);
  });
}
