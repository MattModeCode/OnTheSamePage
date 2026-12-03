/**
 * The externally-consumed index at `_media/.manifest.json`.
 *
 * This is deliberately separate from `manifest.ts`, which is the internal
 * dedup ledger the sync engine reads to decide what to fetch. That one is
 * private and its shape is free to change. This one is a public contract for
 * the downstream note pipeline: one row per landed file, keyed by course and
 * topic, carrying where it went and what it was classified as.
 *
 * Everything here is pure. Reading the previous file and writing the next one
 * is the caller's job (`sync.ts`); this module only knows how to build one
 * entry and how to merge a batch of them into the next generation.
 */
import { courseFolderName } from './routing.js';
import type { Course, Topic } from './types.js';
import type { CourseFolder, MediaBucket, Route } from './routing.js';

export const SIDECAR_VERSION = 1 as const;
export const SIDECAR_PATH = '_media/.manifest.json';

export interface SidecarEntry {
  readonly course: string;
  readonly d2lCourseCode: string;
  readonly topicId: string;
  readonly kind: Topic['kind'];
  readonly title: string;
  readonly sourceUrl: string | null;
  readonly landedPath: string;
  readonly area: Route['area'];
  readonly bucket: MediaBucket | null;
  readonly courseFolder: CourseFolder | null;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly firstSeen: string;
  readonly lastSeen: string;
}

export interface SidecarFile {
  readonly version: typeof SIDECAR_VERSION;
  readonly generatedAt: string;
  readonly files: readonly SidecarEntry[];
}

export interface BuildSidecarEntryInput {
  readonly course: Course;
  readonly topic: Topic;
  readonly route: Route;
  readonly landedPath: string;
  readonly bytes: number | null;
  /** The hash over the downloaded bytes, or null when the writer never had them in hand. */
  readonly sha256: string | null;
  readonly now: string;
}

/** Build one fresh sidecar row. `firstSeen` and `lastSeen` both start at `now`; `mergeSidecar` is what preserves `firstSeen` across runs. */
export function buildSidecarEntry(input: BuildSidecarEntryInput): SidecarEntry {
  const { course, topic, route, landedPath, bytes, sha256, now } = input;
  return {
    course: courseFolderName(course),
    d2lCourseCode: course.code,
    topicId: topic.id,
    kind: topic.kind,
    title: topic.title,
    sourceUrl: topic.downloadUrl,
    landedPath,
    area: route.area,
    bucket: route.area === 'media' ? route.bucket : null,
    courseFolder: route.area === 'course' ? route.folder : null,
    bytes,
    sha256,
    firstSeen: now,
    lastSeen: now,
  };
}

function entryKey(entry: Pick<SidecarEntry, 'd2lCourseCode' | 'topicId'>): string {
  return `${entry.d2lCourseCode}\u0000${entry.topicId}`;
}

/** Earlier of two ISO-8601 timestamps, comparable lexically. */
function earlier(a: string, b: string): string {
  return a <= b ? a : b;
}

/**
 * Merge this run's entries into the previous sidecar file.
 *
 * `firstSeen` is carried forward from the previous generation and never
 * moves later, even if a caller passes a later one by mistake. A `sha256`
 * this run could not compute (the writer never held the bytes) is filled
 * from the previous generation rather than downgraded to null — the hash
 * does not change just because this run happened to be an unchanged-file
 * no-op. An entry the previous file had but this run did not report is
 * dropped: the sidecar reflects what is actually on disk this run, not
 * everything ever seen.
 */
export function mergeSidecar(
  previous: SidecarFile | null,
  next: readonly SidecarEntry[],
  generatedAt: string,
): SidecarFile {
  const priorByKey = new Map<string, SidecarEntry>();
  for (const entry of previous?.files ?? []) {
    priorByKey.set(entryKey(entry), entry);
  }

  const files = next.map((entry) => {
    const prior = priorByKey.get(entryKey(entry));
    if (prior === undefined) return entry;
    return {
      ...entry,
      firstSeen: earlier(prior.firstSeen, entry.firstSeen),
      sha256: entry.sha256 ?? prior.sha256,
    };
  });

  return { version: SIDECAR_VERSION, generatedAt, files };
}

/** Validate an untrusted value read back from disk. Returns null rather than throwing. */
export function parseSidecar(raw: unknown): SidecarFile | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const candidate = raw as Partial<SidecarFile>;
  if (candidate.version !== SIDECAR_VERSION) return null;
  if (typeof candidate.generatedAt !== 'string') return null;
  if (!Array.isArray(candidate.files)) return null;
  for (const entry of candidate.files) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      typeof (entry as Partial<SidecarEntry>).topicId !== 'string' ||
      typeof (entry as Partial<SidecarEntry>).landedPath !== 'string'
    ) {
      return null;
    }
  }
  return {
    version: SIDECAR_VERSION,
    generatedAt: candidate.generatedAt,
    files: candidate.files as readonly SidecarEntry[],
  };
}
