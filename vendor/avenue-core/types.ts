/** Stable identifier for one downloadable or archivable item in D2L. */
export type TopicKind =
  | 'file'
  | 'link'
  | 'html'
  | 'assignment-attachment'
  | 'assignment-submission'
  | 'assignment-feedback'
  | 'announcement'
  | 'announcement-attachment'
  | 'discussion';

export type EntryStatus = 'queued' | 'ok' | 'failed' | 'skipped';

export interface Course {
  readonly orgUnitId: string;
  readonly code: string;
  readonly name: string;
  readonly termId: string | null;
  readonly termName: string | null;
  readonly isActive: boolean;
}

/** A single thing worth saving, as discovered by a crawler. */
export interface Topic {
  readonly id: string;
  readonly orgUnitId: string;
  readonly kind: TopicKind;
  readonly title: string;
  /** Module path from the course root, outermost first. Empty for non-content kinds. */
  readonly modulePath: readonly string[];
  /** Absolute URL to fetch bytes from, or null when the body is inline. */
  readonly downloadUrl: string | null;
  /** Inline body for link/html/announcement/discussion kinds. */
  readonly inlineBody: string | null;
  /** D2L's own revision marker. Any change means re-fetch. */
  readonly revision: string | null;
  readonly suggestedFileName: string | null;
}

/**
 * Why something discovered did not become a file.
 *
 * Every one of these is correct behaviour, and every one of them can lose
 * content without a trace. Naming them is what turns silent data loss into a
 * number the user can see.
 */
export type SkipReason =
  /** A whole section is switched off for this course: 403, 404, or Not Authorized. */
  | 'capability-unavailable'
  /** One module's structure could not be read, so its subtree is missing. */
  | 'module-unreadable'
  /** The recursion limit was hit; a cycle or a very deep tree is truncated here. */
  | 'depth-limit'
  /** A TopicType outside the two recon observed. It may well be downloadable. */
  | 'unrecognised-topic-type'
  /** A response item lacked the fields needed to identify it. */
  | 'malformed-item'
  /** Recognised, and genuinely unreachable: no student route serves the bytes. */
  | 'no-download-route';

/** One reason, one detail, and how many times it happened. */
export interface CrawlSkip {
  readonly reason: SkipReason;
  readonly detail: string;
  readonly count: number;
}

/** What one course's crawl found, and what it could not reach. */
export interface Deadline {
  readonly id: string;
  readonly orgUnitId: string;
  readonly title: string;
  readonly dueAt: string;
  /** The deadline's page on Avenue. */
  readonly url?: string;
  /** Latest own submission, null for an explicit reset, or omitted if unknown. */
  readonly submittedAt?: string | null;
}

export interface CrawlOutcome {
  readonly topics: readonly Topic[];
  readonly skips: readonly CrawlSkip[];
  readonly deadlines: readonly Deadline[];
  /** Dated-looking items that did not become deadlines, so a missing one can be traced. */
  readonly ignored: readonly string[];
}

export interface ManifestEntry {
  readonly courseId: string;
  readonly topicId: string;
  readonly kind: TopicKind;
  readonly revision: string | null;
  readonly title: string;
  /** Where the file was asked to go. Planning and dedup key on this. */
  readonly path: string;
  /**
   * Where chrome actually put it, absolute, as the DownloadItem reported.
   *
   * Chrome rewrites an extension to match the media type it is handed, appends
   * "(2)" on a collision, and turns a slash in a name into a directory. The
   * request is a request; only the item knows the result, and a record that
   * does not match the disk is worse than no record because dedup trusts it.
   */
  readonly savedAs: string | null;
  readonly status: EntryStatus;
  readonly fetchedAt: string | null;
  readonly bytes: number | null;
  readonly attempts: number;
  readonly lastError: string | null;
}

export interface CourseState {
  readonly orgUnitId: string;
  readonly code: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly lastSyncedAt: string | null;
}

export interface Manifest {
  readonly version: 1;
  readonly entries: Readonly<Record<string, ManifestEntry>>;
  readonly courses: Readonly<Record<string, CourseState>>;
  readonly lastSyncedAt: string | null;
}

export interface Settings {
  readonly downloadSubpath: string;
  /**
   * When true, plan paths through `routing.ts`'s course-code mapping and
   * media/course classification instead of the flat `<subfolder>/<course>/<modules>`
   * layout. Default on. Flip off to reach the old layout exactly, unchanged.
   */
  readonly flattenIntoFirstYear: boolean;
  readonly includePastTerms: boolean;
  readonly autoSyncEnabled: boolean;
  readonly autoSyncIntervalHours: number;
  readonly concurrency: number;
  readonly kinds: Readonly<Record<TopicKind, boolean>>;
}

/** What one sync pass decided to do. */
export interface SyncPlan {
  readonly toFetch: readonly Topic[];
  readonly unchanged: number;
  readonly retrying: number;
}

/** What the current or most recent sync run is doing. Read by the UI, written by the worker. */
export interface LastRun {
  readonly downloaded: number;
  readonly failed: number;
  readonly finishedAt: string;
}

export interface RunStatus {
  readonly phase: 'idle' | 'crawling' | 'downloading';
  readonly done: number;
  readonly total: number;
  readonly courseInFlight: string | null;
  readonly lastRun: LastRun | null;
  readonly error: string | null;
  /** Everything the crawl could not reach this run, by course. Never hidden. */
  readonly skips: Readonly<Record<string, readonly CrawlSkip[]>>;
}
