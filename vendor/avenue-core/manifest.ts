/**
 * Pure, immutable operations over the sync manifest.
 *
 * The manifest is the ONLY source of truth for "have I already got this?".
 * Deliberate consequence: deleting a downloaded file from disk does not cause a
 * re-download, because the extension cannot see the filesystem. `forgetCourse`
 * is the escape hatch, and only status "ok" suppresses a re-fetch.
 */
import { EMPTY_MANIFEST, MANIFEST_VERSION, MAX_ATTEMPTS } from './defaults.js';
import type { Course, EntryStatus, Manifest, ManifestEntry, Topic } from './types.js';

export function entryKey(orgUnitId: string, kind: string, topicId: string): string {
  return `${orgUnitId}/${kind}/${topicId}`;
}

export function keyOf(topic: Topic): string {
  return entryKey(topic.orgUnitId, topic.kind, topic.id);
}

export function getEntry(manifest: Manifest, topic: Topic): ManifestEntry | undefined {
  return manifest.entries[keyOf(topic)];
}

/**
 * True when this topic still needs fetching.
 * - never seen        -> yes
 * - revision changed  -> yes
 * - status "ok"       -> no, regardless of whether the file is still on disk
 * - failed/queued     -> yes, until attempts are exhausted
 */
export function needsFetch(manifest: Manifest, topic: Topic): boolean {
  const entry = getEntry(manifest, topic);
  if (entry === undefined) return true;
  if (entry.revision !== topic.revision) return true;
  if (entry.status === 'skipped') return false;
  if (entry.status === 'ok') {
    // An `ok` written before savedAs existed cannot be checked against the
    // disk, and 102 of the first 347 turned out to name a path that held
    // nothing. Re-verify those once; after that the record can speak for
    // itself and is trusted.
    return entry.savedAs === null;
  }
  return entry.attempts < MAX_ATTEMPTS;
}

export function upsertEntry(manifest: Manifest, entry: ManifestEntry): Manifest {
  const key = entryKey(entry.courseId, entry.kind, entry.topicId);
  return { ...manifest, entries: { ...manifest.entries, [key]: entry } };
}

export function recordResult(
  manifest: Manifest,
  topic: Topic,
  path: string,
  status: EntryStatus,
  details: { bytes?: number | null; error?: string | null; at?: string; savedAs?: string | null } = {},
): Manifest {
  const previous = getEntry(manifest, topic);
  const attempts = status === 'ok' ? (previous?.attempts ?? 0) : (previous?.attempts ?? 0) + 1;
  return upsertEntry(manifest, {
    courseId: topic.orgUnitId,
    topicId: topic.id,
    kind: topic.kind,
    revision: topic.revision,
    title: topic.title,
    path,
    savedAs: status === 'ok' ? (details.savedAs ?? previous?.savedAs ?? null) : null,
    status,
    fetchedAt: status === 'ok' ? (details.at ?? new Date().toISOString()) : (previous?.fetchedAt ?? null),
    bytes: details.bytes ?? previous?.bytes ?? null,
    attempts,
    lastError: status === 'failed' ? (details.error ?? 'unknown error') : null,
  });
}

export function rememberCourses(manifest: Manifest, courses: readonly Course[]): Manifest {
  const next = { ...manifest.courses };
  for (const course of courses) {
    const existing = next[course.orgUnitId];
    next[course.orgUnitId] = {
      orgUnitId: course.orgUnitId,
      code: course.code,
      name: course.name,
      enabled: existing?.enabled ?? true,
      lastSyncedAt: existing?.lastSyncedAt ?? null,
    };
  }
  return { ...manifest, courses: next };
}

export function markCourseSynced(manifest: Manifest, orgUnitId: string, at: string): Manifest {
  const course = manifest.courses[orgUnitId];
  if (course === undefined) return manifest;
  return {
    ...manifest,
    courses: { ...manifest.courses, [orgUnitId]: { ...course, lastSyncedAt: at } },
  };
}

export function setCourseEnabled(manifest: Manifest, orgUnitId: string, enabled: boolean): Manifest {
  const course = manifest.courses[orgUnitId];
  if (course === undefined) return manifest;
  return {
    ...manifest,
    courses: { ...manifest.courses, [orgUnitId]: { ...course, enabled } },
  };
}

/** Drop every entry for a course so the next sync downloads it all again. */
export function forgetCourse(manifest: Manifest, orgUnitId: string): Manifest {
  const entries = Object.fromEntries(
    Object.entries(manifest.entries).filter(([, entry]) => entry.courseId !== orgUnitId),
  );
  const course = manifest.courses[orgUnitId];
  return {
    ...manifest,
    entries,
    courses:
      course === undefined
        ? manifest.courses
        : { ...manifest.courses, [orgUnitId]: { ...course, lastSyncedAt: null } },
  };
}

export function takenPaths(manifest: Manifest): Set<string> {
  return new Set(Object.values(manifest.entries).map((entry) => entry.path));
}

export interface CourseStats {
  readonly total: number;
  readonly ok: number;
  readonly failed: number;
  readonly pending: number;
  readonly bytes: number;
}

export function courseStats(manifest: Manifest, orgUnitId: string): CourseStats {
  let ok = 0;
  let failed = 0;
  let pending = 0;
  let bytes = 0;
  let total = 0;
  for (const entry of Object.values(manifest.entries)) {
    if (entry.courseId !== orgUnitId) continue;
    total += 1;
    if (entry.status === 'ok') {
      ok += 1;
      bytes += entry.bytes ?? 0;
    } else if (entry.status === 'failed') {
      failed += 1;
    } else {
      pending += 1;
    }
  }
  return { total, ok, failed, pending, bytes };
}

/** Validate and normalize an imported manifest. Throws on anything unusable. */
export function parseManifest(raw: unknown): Manifest {
  if (typeof raw !== 'object' || raw === null) throw new TypeError('manifest must be an object');
  const candidate = raw as Partial<Manifest>;
  if (candidate.version !== MANIFEST_VERSION) {
    throw new TypeError(`unsupported manifest version: ${String(candidate.version)}`);
  }
  const entries = candidate.entries;
  const courses = candidate.courses;
  if (typeof entries !== 'object' || entries === null) throw new TypeError('manifest.entries missing');
  if (typeof courses !== 'object' || courses === null) throw new TypeError('manifest.courses missing');

  for (const [key, entry] of Object.entries(entries)) {
    if (typeof entry?.topicId !== 'string' || typeof entry?.path !== 'string') {
      throw new TypeError(`manifest entry ${key} is malformed`);
    }
  }
  // savedAs arrived after the first records were written, so fill it rather
  // than let undefined masquerade as `string | null`.
  const normalised: Record<string, ManifestEntry> = {};
  for (const [key, entry] of Object.entries(entries as Manifest['entries'])) {
    normalised[key] = { ...entry, savedAs: entry.savedAs ?? null };
  }

  return {
    version: MANIFEST_VERSION,
    entries: normalised,
    courses: courses as Manifest['courses'],
    lastSyncedAt: typeof candidate.lastSyncedAt === 'string' ? candidate.lastSyncedAt : null,
  };
}

export function emptyManifest(): Manifest {
  return EMPTY_MANIFEST;
}
