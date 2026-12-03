// Entry point bundled into src/sync/avenue/core.cjs by scripts/build-core.cjs.
export { D2LClient } from './d2l/client.js';
export { D2LCrawler } from './d2l/crawler.js';
export { countSkips } from './d2l/ledger.js';
export { planCourse, plannedPath } from './diff.js';
export { emptyManifest, keyOf, markCourseSynced, parseManifest, recordResult, rememberCourses } from './manifest.js';
export { DEFAULT_SETTINGS } from './defaults.js';
export { ConcurrencyPool } from './pool.js';
export { isConfined, sanitizeSegment, buildPath } from './paths.js';
