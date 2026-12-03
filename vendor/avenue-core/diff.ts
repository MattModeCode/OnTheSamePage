/** Turn a crawl result plus the existing manifest into the work for this run. */
import { buildPath, safeDownloadName, splitSubpath, uniquePath } from './paths.js';
import { keyOf, needsFetch, takenPaths } from './manifest.js';
import { classifyTopic, courseFolderName } from './routing.js';
import type { Course, Manifest, Settings, SyncPlan, Topic } from './types.js';

export const COURSE_META_FOLDER = '_course';

/** Where one topic lands, relative to the download root. */
export function plannedPath(course: Course, topic: Topic, root: string): string {
  const courseFolder = course.code === '' ? course.name : `${course.code} - ${course.name}`;
  // chrome.downloads rejects some extensions outright, so the name is made
  // acceptable here rather than at download time: the manifest must record
  // the path the file actually has.
  const name = safeDownloadName(topic.suggestedFileName ?? topic.title);

  switch (topic.kind) {
    case 'file':
    case 'link':
    case 'html':
      return buildPath([...splitSubpath(root), courseFolder, ...topic.modulePath, name]);
    case 'assignment-attachment':
    case 'assignment-submission':
    case 'assignment-feedback':
      return buildPath([
        ...splitSubpath(root),
        courseFolder,
        COURSE_META_FOLDER,
        'Assignments',
        ...topic.modulePath,
        name,
      ]);
    case 'announcement':
    case 'announcement-attachment':
      return buildPath([...splitSubpath(root), courseFolder, COURSE_META_FOLDER, 'Announcements', name]);
    case 'discussion':
      return buildPath([
        ...splitSubpath(root),
        courseFolder,
        COURSE_META_FOLDER,
        'Discussions',
        ...topic.modulePath,
        name,
      ]);
  }
}

/**
 * Where one topic lands under a First Year course directory chosen as the
 * sync root itself: `_media/<bucket>/<file>` for anything classified as
 * media, or `<course folder>/<course subfolder>/<module path>/<file>` for
 * everything else. The course subfolder's own fixed shape (Syllabus,
 * "Course documents", Tutorials, Assignments) is always preserved — the D2L
 * module structure nests *inside* it, never replaces it.
 */
export function plannedPathRouted(course: Course, topic: Topic): string {
  const name = safeDownloadName(topic.suggestedFileName ?? topic.title);
  const route = classifyTopic(topic, course);
  if (route.area === 'media') {
    return buildPath(['_media', route.bucket, name]);
  }
  return buildPath([courseFolderName(course), route.folder, ...topic.modulePath, name]);
}

/**
 * Dispatch to the routed or the flat planner, per `settings.flattenIntoFirstYear`.
 * Off leaves today's `<subfolder>/<course>/<modules>` layout exactly as it was.
 */
export function plannedPathForSettings(course: Course, topic: Topic, settings: Settings): string {
  if (settings.flattenIntoFirstYear) return plannedPathRouted(course, topic);
  return plannedPath(course, topic, settings.downloadSubpath);
}

export interface PlannedTopic {
  readonly topic: Topic;
  readonly path: string;
}

export interface CoursePlan extends SyncPlan {
  readonly planned: readonly PlannedTopic[];
}

/**
 * Decide what to fetch. Deterministic: the same manifest and the same topics
 * always yield the same plan, which is what makes a second sync a no-op.
 */
export function planCourse(
  course: Course,
  topics: readonly Topic[],
  manifest: Manifest,
  settings: Settings,
): CoursePlan {
  const taken = takenPaths(manifest);
  const planned: PlannedTopic[] = [];
  let unchanged = 0;
  let retrying = 0;

  const seen = new Set<string>();

  for (const topic of topics) {
    const key = keyOf(topic);
    if (seen.has(key)) continue;
    seen.add(key);

    if (settings.kinds[topic.kind] !== true) continue;

    if (!needsFetch(manifest, topic)) {
      unchanged += 1;
      continue;
    }

    const existing = manifest.entries[key];
    if (existing !== undefined) retrying += 1;

    // Re-use the path we already assigned so a retry overwrites rather than duplicates.
    const path =
      existing !== undefined && existing.revision === topic.revision
        ? existing.path
        : uniquePath(plannedPathForSettings(course, topic, settings), taken);
    taken.add(path);
    planned.push({ topic, path });
  }

  return {
    planned,
    toFetch: planned.map((item) => item.topic),
    unchanged,
    retrying,
  };
}
