/**
 * Parsers from D2L's observed JSON into domain types.
 *
 * Every shape here was watched on a live tenant and is pinned by a fixture in
 * `tests/fixtures/`. The input is still treated as untrusted: D2L is a remote
 * system that can change under us, and a missing field must degrade to a skipped
 * item rather than a thrown crawl.
 */

import type { Course, Topic, TopicKind } from '../types.js';
import { CONTENT_TYPE, TOPIC_TYPE, endpointUrl } from './endpoints.js';
import type { SkipLedger } from './ledger.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function id(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return str(value);
}

/**
 * D2L reports "this tool is switched off for this course" as a 403 body rather
 * than an empty list. Observed on discussions: one enrolled course returned this
 * while another returned `[]` for the same user in the same session.
 */
export function isNotAuthorized(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  return asArray(raw['Errors']).some(
    (error) => isRecord(error) && str(error['Message']) === 'Not Authorized',
  );
}

/**
 * The human-facing code is the prefix of `OrgUnit.Name` before the colon.
 * `OrgUnit.Code` is not it — that embeds the instructor MacID and term
 * (`ENGINEER_1P13A_instr01_2269`) and must never reach the UI.
 */
export function splitCourseName(name: string): { code: string; title: string } {
  const colon = name.indexOf(':');
  if (colon === -1) return { code: name.trim(), title: name.trim() };
  return { code: name.slice(0, colon).trim(), title: name.slice(colon + 1).trim() };
}

export function parseCourses(raw: unknown, ledger?: SkipLedger): Course[] {
  const items = isRecord(raw) ? asArray(raw['Items']) : asArray(raw);
  const courses: Course[] = [];
  for (const item of items) {
    if (!isRecord(item)) {
      ledger?.note('malformed-item', 'enrollment');
      continue;
    }
    const unit = item['OrgUnit'];
    if (!isRecord(unit)) {
      ledger?.note('malformed-item', 'enrollment');
      continue;
    }
    const orgUnitId = id(unit['Id']);
    const rawName = str(unit['Name']);
    if (orgUnitId === null || rawName === null) {
      // A course that cannot be identified is a course that silently disappears
      // from every later sync, so this drop is always counted.
      ledger?.note('malformed-item', 'enrollment');
      continue;
    }
    const access = isRecord(item['Access']) ? item['Access'] : {};
    const { code, title } = splitCourseName(rawName);
    courses.push({
      orgUnitId,
      code,
      name: title,
      termId: null,
      termName: null,
      isActive: access['IsActive'] !== false,
    });
  }
  return courses;
}

/** The bookmark to resume paging from, or null when the last page was reached. */
export function nextBookmark(raw: unknown): string | null {
  if (!isRecord(raw)) return null;
  const paging = raw['PagingInfo'];
  if (!isRecord(paging)) return null;
  if (paging['HasMoreItems'] !== true) return null;
  return str(paging['Bookmark']);
}

export interface ModuleRef {
  readonly kind: 'module';
  readonly id: string;
  readonly title: string;
}

export interface TopicRef {
  readonly kind: 'topic';
  readonly id: string;
  readonly title: string;
  readonly topicType: number;
  readonly url: string | null;
  readonly lastModified: string | null;
}

export type StructureItem = ModuleRef | TopicRef;

function toStructureItem(raw: unknown, ledger?: SkipLedger): StructureItem | null {
  if (!isRecord(raw)) {
    ledger?.note('malformed-item', 'structure entry');
    return null;
  }
  const itemId = id(raw['Id']);
  const title = str(raw['Title']);
  if (itemId === null || title === null) {
    ledger?.note('malformed-item', 'structure entry');
    return null;
  }
  if (raw['Type'] === CONTENT_TYPE.module) return { kind: 'module', id: itemId, title };
  if (raw['Type'] !== CONTENT_TYPE.topic) {
    ledger?.note('malformed-item', `content Type ${String(raw['Type'])}`);
    return null;
  }
  const topicType = raw['TopicType'];
  return {
    kind: 'topic',
    id: itemId,
    title,
    topicType: typeof topicType === 'number' ? topicType : -1,
    url: str(raw['Url']),
    lastModified: str(raw['LastModifiedDate']),
  };
}

export function parseStructure(raw: unknown, ledger?: SkipLedger): StructureItem[] {
  const items: StructureItem[] = [];
  for (const entry of asArray(raw)) {
    const item = toStructureItem(entry, ledger);
    if (item !== null) items.push(item);
  }
  return items;
}

/**
 * Top-level modules from `content/root/`.
 *
 * Only the module identities are returned. An inlined `Structure` is deliberately
 * ignored everywhere it appears: it holds depth-1 stubs shaped
 * `{Id,Title,ShortTitle,Type,LastModifiedDate}` with no `TopicType` and no `Url`,
 * so a topic read from a stub cannot be downloaded. Resolving a module always
 * means calling `moduleStructure` on it.
 */
export function parseRootModules(raw: unknown, ledger?: SkipLedger): ModuleRef[] {
  const roots: ModuleRef[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) {
      ledger?.note('malformed-item', 'root module');
      continue;
    }
    const moduleId = id(entry['Id']);
    const title = str(entry['Title']);
    if (moduleId === null || title === null) {
      ledger?.note('malformed-item', 'root module');
      continue;
    }
    roots.push({ kind: 'module', id: moduleId, title });
  }
  return roots;
}

function fileNameFromUrl(url: string | null): string | null {
  if (url === null) return null;
  const withoutQuery = url.split('?')[0] ?? url;
  const last = withoutQuery.split('/').pop();
  if (last === undefined || last.length === 0) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** An html topic is still a file on disk; the kind only changes how it is counted. */
function contentKind(fileName: string | null): TopicKind {
  if (fileName === null) return 'file';
  return /\.x?html?$/i.test(fileName) ? 'html' : 'file';
}

export function toContentTopic(
  ref: TopicRef,
  orgUnitId: string,
  modulePath: readonly string[],
  origin?: string,
  ledger?: SkipLedger,
): Topic | null {
  if (ref.topicType === TOPIC_TYPE.link) {
    // A link has no bytes. Archiving the destination keeps the reference without
    // pretending a file was downloaded.
    return {
      id: ref.id,
      orgUnitId,
      kind: 'link',
      title: ref.title,
      modulePath,
      downloadUrl: null,
      inlineBody: ref.url ?? '',
      revision: ref.lastModified,
      suggestedFileName: `${ref.title}.url.txt`,
    };
  }
  if (ref.topicType === TOPIC_TYPE.contentService) {
    // A lecture recording behind Brightspace Content Service. Its Url is a URN,
    // not an address, and no student route serves the bytes. Recording it as a
    // topic would park a permanent failure in the manifest for every one.
    ledger?.note('no-download-route', 'content service video');
    return null;
  }
  if (ref.topicType !== TOPIC_TYPE.file) {
    // Recon observed only 1 (file) and 3 (link). Anything else may well be
    // downloadable; refusing it quietly is how content goes missing, so the
    // refusal is counted and named by the type it saw.
    ledger?.note('unrecognised-topic-type', `TopicType ${ref.topicType}`);
    return null;
  }
  const fileName = fileNameFromUrl(ref.url);
  return {
    id: ref.id,
    orgUnitId,
    kind: contentKind(fileName),
    title: ref.title,
    modulePath,
    downloadUrl: endpointUrl('fileDownload', { orgUnitId, topicId: ref.id }, origin),
    inlineBody: null,
    revision: ref.lastModified,
    suggestedFileName: fileName,
  };
}

/**
 * Announcements, and the files hanging off them.
 *
 * Recon reported `Attachments` empty in every item it saw and the parser was
 * written to match, so five lecture PDFs across two courses were invisible —
 * not skipped, not counted, simply never looked for. An empty field in one
 * course is not evidence about the field.
 */
export function parseAnnouncements(raw: unknown, orgUnitId: string, origin?: string): Topic[] {
  const topics: Topic[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    const newsId = id(entry['Id']);
    const title = str(entry['Title']);
    if (newsId === null || title === null) continue;
    const body = isRecord(entry['Body']) ? entry['Body'] : {};
    topics.push({
      id: newsId,
      orgUnitId,
      kind: 'announcement',
      title,
      modulePath: ['Announcements'],
      downloadUrl: null,
      inlineBody: str(body['Html']) ?? str(body['Text']) ?? '',
      revision: str(entry['LastModifiedDate']) ?? str(entry['CreatedDate']),
      suggestedFileName: `${title}.html`,
    });
    for (const file of asArray(entry['Attachments'])) {
      if (!isRecord(file)) continue;
      const fileId = id(file['FileId']);
      const fileName = str(file['FileName']);
      if (fileId === null || fileName === null) continue;
      topics.push({
        id: `news-${newsId}-file-${fileId}`,
        orgUnitId,
        kind: 'announcement-attachment',
        title: fileName,
        modulePath: ['Announcements'],
        downloadUrl: endpointUrl('newsAttachment', { orgUnitId, newsId, fileId }, origin),
        inlineBody: null,
        revision: str(entry['LastModifiedDate']) ?? str(entry['CreatedDate']),
        suggestedFileName: fileName,
      });
    }
  }
  return topics;
}

export interface AssignmentFolder {
  readonly id: string;
  readonly name: string;
  readonly dueDate: string | null;
  readonly attachments: Topic[];
  /** True when the date is the folder's closing time, because no due date was set. */
  readonly closesOnly: boolean;
}

export function parseAssignmentFolders(
  raw: unknown,
  orgUnitId: string,
  origin?: string,
): AssignmentFolder[] {
  const folders: AssignmentFolder[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    const folderId = id(entry['Id']);
    const name = str(entry['Name']);
    if (folderId === null || name === null) continue;
    const attachments: Topic[] = [];
    for (const file of asArray(entry['Attachments'])) {
      if (!isRecord(file)) continue;
      const fileId = id(file['FileId']);
      const fileName = str(file['FileName']);
      if (fileId === null || fileName === null) continue;
      attachments.push({
        id: `dropbox-${folderId}-attachment-${fileId}`,
        orgUnitId,
        kind: 'assignment-attachment',
        title: fileName,
        modulePath: ['Assignments', name],
        downloadUrl: endpointUrl(
          'dropboxFolderAttachment',
          { orgUnitId, folderId, fileId },
          origin,
        ),
        inlineBody: null,
        revision: null,
        suggestedFileName: fileName,
      });
    }
    // A folder with no due date still has a closing time worth showing: pre-labs are often set up that way.
    const availability = isRecord(entry['Availability']) ? entry['Availability'] : {};
    const due = str(entry['DueDate']);
    const closes = due === null ? str(availability['EndDate']) : null;
    folders.push({ id: folderId, name, dueDate: due ?? closes, attachments, closesOnly: due === null && closes !== null });
  }
  return folders;
}

/**
 * Own submissions, plus returned feedback files when any exist.
 *
 * Feedback was `null` in every folder observed during recon, because nothing was
 * graded yet. The feedback branch is therefore written from D2L's documented
 * shape and is NOT fixture-backed — it is the one place in this file running on
 * assumption, and it degrades to producing nothing rather than guessing wrong.
 */
export function parseSubmissions(
  raw: unknown,
  orgUnitId: string,
  folderId: string,
  folderName: string,
  origin?: string,
): Topic[] {
  const topics: Topic[] = [];
  const modulePath = ['Assignments', folderName];

  const pushFiles = (
    files: unknown,
    kind: TopicKind,
    marker: string,
    revision: string | null,
    downloadUrlFor: (fileId: string) => string,
  ) => {
    for (const file of asArray(files)) {
      if (!isRecord(file)) continue;
      if (file['IsDeleted'] === true) continue;
      const fileId = id(file['FileId']);
      const fileName = str(file['FileName']);
      if (fileId === null || fileName === null) continue;
      topics.push({
        id: `dropbox-${folderId}-${marker}-${fileId}`,
        orgUnitId,
        kind,
        title: fileName,
        modulePath,
        // A topic with neither a URL nor a body cannot be fetched at all — the
        // downloader throws on it — so every assignment file gets a real route.
        downloadUrl: downloadUrlFor(fileId),
        inlineBody: null,
        revision,
        suggestedFileName: fileName,
      });
    }
  };

  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    for (const submission of asArray(entry['Submissions'])) {
      if (!isRecord(submission)) continue;
      const submissionId = id(submission['Id']);
      if (submissionId === null) continue;
      pushFiles(
        submission['Files'],
        'assignment-submission',
        'submission',
        str(submission['SubmissionDate']),
        (fileId) =>
          endpointUrl(
            'dropboxSubmissionFile',
            { orgUnitId, folderId, submissionId, fileId },
            origin,
          ),
      );
    }
    const feedback = entry['Feedback'];
    const identity = isRecord(entry['Entity']) ? entry['Entity'] : {};
    const entityId = id(identity['EntityId']);
    if (isRecord(feedback) && entityId !== null) {
      const entityType = str(identity['EntityType']) ?? 'User';
      pushFiles(
        feedback['Files'],
        'assignment-feedback',
        'feedback',
        str(feedback['GradedDate']),
        (fileId) =>
          endpointUrl(
            'dropboxFeedbackFile',
            { orgUnitId, folderId, entityType, entityId, fileId },
            origin,
          ),
      );
    }
  }
  return topics;
}

/**
 * Stands in for a submission whose date cannot be read. It is a fixed value, not the crawl time, so
 * repeat passes report the same thing and nothing churns; any real date later than it replaces it.
 */
export const UNDATED_SUBMISSION = '1970-01-01T00:00:00.000Z';

// A documented Unsubmitted entity is affirmative evidence, unlike a missing or unreadable entry.
// Restrict this to the single entity returned by the student-facing route.
export function unsubmittedUser(raw: unknown): string | null {
  const entries = asArray(raw);
  const entry = entries[0];
  return entries.length === 1 && isRecord(entry) && isRecord(entry['Entity'])
    && entry['Entity']['EntityType'] === 'User' && entry['Status'] === 0
    && Array.isArray(entry['Submissions']) && entry['Submissions'].length === 0
    && entry['CompletionDate'] === null ? id(entry['Entity']['EntityId']) : null;
}

export const whoAmIUser = (raw: unknown): string | null => isRecord(raw) ? id(raw['Identifier']) : null;

/**
 * When the latest own submission went in, or null with none. A submission without a readable
 * date still counts as submitted, so it reports UNDATED_SUBMISSION.
 */
export function latestSubmissionDate(raw: unknown): string | null {
  let found = false;
  let latest: string | null = null;
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    for (const submission of asArray(entry['Submissions'])) {
      if (!isRecord(submission)) continue;
      found = true;
      const date = str(submission['SubmissionDate']);
      if (date !== null && Number.isFinite(Date.parse(date)) && (latest === null || Date.parse(date) > Date.parse(latest))) latest = date;
    }
  }
  return found ? (latest ?? UNDATED_SUBMISSION) : null;
}

export interface ForumRef {
  readonly id: string;
  readonly name: string;
}

export function parseForums(raw: unknown): ForumRef[] {
  const forums: ForumRef[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    const forumId = id(entry['ForumId'] ?? entry['Id']);
    const name = str(entry['Name']) ?? str(entry['Title']);
    if (forumId === null || name === null) continue;
    forums.push({ id: forumId, name });
  }
  return forums;
}

export function parseDiscussionTopics(raw: unknown): ForumRef[] {
  const topics: ForumRef[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    const topicId = id(entry['TopicId'] ?? entry['Id']);
    const name = str(entry['Name']) ?? str(entry['Title']);
    if (topicId === null || name === null) continue;
    topics.push({ id: topicId, name });
  }
  return topics;
}

export function parsePosts(
  raw: unknown,
  orgUnitId: string,
  forumName: string,
  topicName: string,
): Topic[] {
  const posts: Topic[] = [];
  for (const entry of asArray(raw)) {
    if (!isRecord(entry)) continue;
    const postId = id(entry['PostId'] ?? entry['Id']);
    if (postId === null) continue;
    const subject = str(entry['Subject']) ?? `Post ${postId}`;
    const message = isRecord(entry['Message']) ? entry['Message'] : {};
    posts.push({
      id: `post-${postId}`,
      orgUnitId,
      kind: 'discussion',
      title: subject,
      modulePath: ['Discussions', forumName, topicName],
      downloadUrl: null,
      inlineBody: str(message['Html']) ?? str(message['Text']) ?? '',
      revision: str(entry['LastEditedDate']) ?? str(entry['DatePosted']),
      suggestedFileName: `${subject}.html`,
    });
  }
  return posts;
}

/** Items of a D2L list response: a bare array, or an ObjectListPage's Objects / Items. */
function listItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw)) return asArray(raw['Objects'] ?? raw['Items']);
  return [];
}

export interface RawDeadline {
  readonly id: string;
  readonly title: string;
  readonly dueAt: string;
}

/** Quizzes that carry a due date. Anything else about a quiz is ignored. */
export function parseQuizDeadlines(raw: unknown): RawDeadline[] {
  const found: RawDeadline[] = [];
  for (const entry of listItems(raw)) {
    if (!isRecord(entry)) continue;
    const quizId = id(entry['QuizId']);
    const name = str(entry['Name']);
    const due = str(entry['DueDate']);
    if (quizId !== null && name !== null && due !== null) found.push({ id: `quiz-${quizId}`, title: name, dueAt: due });
  }
  return found;
}

const DEADLINE_WORD = /\b(due|deadline|mid-?term|exam|test|quiz|assignment|project|presentation|lab report|closes|pre-?lab|milestone|submission|submit|report|reflection|homework|worksheet|essay)\b/i;

/** Titles of calendar entries that were left out because they do not read as deadlines. */
export function ignoredCalendarTitles(raw: unknown): string[] {
  const titles: string[] = [];
  for (const entry of listItems(raw)) {
    if (!isRecord(entry)) continue;
    const title = str(entry['Title']);
    if (title !== null && !DEADLINE_WORD.test(title)) titles.push(title);
  }
  return titles;
}

/**
 * Course calendar entries that read as deadlines. A course calendar also lists lectures and
 * tutorials, so an event is kept only when its title names work or an exam.
 */
export function parseCalendarDeadlines(raw: unknown): RawDeadline[] {
  const found: RawDeadline[] = [];
  for (const entry of listItems(raw)) {
    if (!isRecord(entry)) continue;
    const eventId = id(entry['CalendarEventId']);
    const title = str(entry['Title']);
    const start = str(entry['StartDateTime']);
    if (eventId !== null && title !== null && start !== null && DEADLINE_WORD.test(title)) {
      found.push({ id: `calendar-${eventId}`, title, dueAt: start });
    }
  }
  return found;
}
