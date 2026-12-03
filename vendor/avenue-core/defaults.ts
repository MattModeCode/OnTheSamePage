import type { Manifest, Settings } from './types.js';

export const MANIFEST_VERSION = 1 as const;

export const MIN_INTERVAL_HOURS = 1;
export const MAX_INTERVAL_HOURS = 168;
export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 6;
export const MAX_ATTEMPTS = 3;

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  downloadSubpath: 'Avenue',
  flattenIntoFirstYear: true,
  includePastTerms: false,
  autoSyncEnabled: true,
  autoSyncIntervalHours: 6,
  concurrency: 3,
  kinds: Object.freeze({
    file: true,
    link: true,
    html: true,
    'assignment-attachment': true,
    'assignment-submission': true,
    'assignment-feedback': true,
    announcement: true,
    'announcement-attachment': true,
    discussion: true,
  }),
});

export const EMPTY_MANIFEST: Manifest = Object.freeze({
  version: MANIFEST_VERSION,
  entries: Object.freeze({}),
  courses: Object.freeze({}),
  lastSyncedAt: null,
});
