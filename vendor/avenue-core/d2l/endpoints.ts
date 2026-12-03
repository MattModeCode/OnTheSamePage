/**
 * The single place D2L's wire format is assumed.
 *
 * Phase 0a recon ran on 2026-09-21 against a live McMaster Avenue session.
 * `verified` is true only for a route that was watched to respond on this tenant,
 * and stays false for anything still running on assumption. Response bodies for
 * the verified routes are committed under `tests/fixtures/`.
 *
 * The crawler, planner and manifest do not know these shapes — recon edits THIS
 * FILE and ENDPOINTS.md and nothing else.
 */

export const AVENUE_ORIGIN = 'https://avenue.cllmcmaster.ca';

/**
 * Observed at /d2l/api/versions/ on 2026-09-21. The previous guesses (le 1.67,
 * lp 1.31) were both inside SupportedVersions, so they would have worked silently
 * on a decade-old surface rather than failing loudly. Still discovered at runtime;
 * these are the fallbacks.
 */
export const DEFAULT_API_VERSIONS = { lp: '1.63', le: '1.99' } as const;

/**
 * The whole content tree in one request, nested Modules and Topics included.
 *
 * Found during step 8 while looking for a source independent of root+structure.
 * It makes the recursive walk's one-request-per-module cost avoidable: a course
 * with thirty modules is one request here against thirty-one there. The crawler
 * does NOT use it yet — switching is a behaviour change that deserves its own
 * change and its own tests, not a quiet swap at the end of a verification run.
 */
export const CONTENT_TOC = '/d2l/api/le/{le}/{orgUnitId}/content/toc';

/**
 * `Type` on a content item. Observed: modules are 0, topics are 1. A module's
 * `Structure` mixes both, so the crawler branches on this before recursing.
 */
export const CONTENT_TYPE = { module: 0, topic: 1 } as const;

/**
 * `TopicType` on a topic.
 *
 * 1 carries a tenant-relative `Url` under /content/enforced/…; 3 carries an
 * absolute external URL. 11 is a Brightspace Content Service item whose `Url`
 * is a `d2l:brightspace:content:…:video:…` URN rather than an address, and it
 * has no student-reachable download: `DirectFileTopicDownload` answers 403 and
 * `content/topics/{id}/file` answers 404. It is listed here so the crawler can
 * name what it is refusing instead of dropping it as an unknown number.
 *
 * Any other value is genuinely unobserved and must not be assumed.
 */
export const TOPIC_TYPE = { file: 1, link: 3, contentService: 11 } as const;

export type Capability =
  | 'versions'
  | 'whoami'
  | 'enrollments'
  | 'contentRoot'
  | 'moduleStructure'
  | 'fileDownload'
  | 'dropboxFolders'
  | 'dropboxSubmissions'
  | 'dropboxFolderAttachment'
  | 'dropboxSubmissionFile'
  | 'dropboxFeedbackFile'
  | 'quizzes'
  | 'calendarEvents'
  | 'news'
  | 'newsAttachment'
  | 'discussionForums'
  | 'discussionTopics'
  | 'discussionPosts';

export interface EndpointSpec {
  readonly capability: Capability;
  /** Template with {orgUnitId}, {le}, {lp}, {moduleId}, {topicId}, {folderId}, {forumId} holes. */
  readonly template: string;
  /** True only when this exact call was watched to respond on Avenue. */
  readonly verified: boolean;
  /** How the crawler proceeds when this endpoint 404s, 403s or returns HTML. */
  readonly fallback: 'dom-scrape' | 'skip';
  readonly note: string;
}

export const ENDPOINTS: Readonly<Record<Capability, EndpointSpec>> = Object.freeze({
  whoami: {
    capability: 'whoami',
    template: '/d2l/api/lp/{lp}/users/whoami',
    verified: true,
    fallback: 'skip',
    note: 'The signed-in session probe also uses this route.',
  },
  versions: {
    capability: 'versions',
    template: '/d2l/api/versions/',
    verified: true,
    fallback: 'skip',
    note: 'Returns every ProductCode with LatestVersion. Used to pin lp/le rather than guess.',
  },
  enrollments: {
    capability: 'enrollments',
    template: '/d2l/api/lp/{lp}/enrollments/myenrollments/?orgUnitTypeId=3',
    verified: true,
    fallback: 'dom-scrape',
    note: 'Paged via PagingInfo.Bookmark. Course code lives in OrgUnit.Name as "CODE:Title"; OrgUnit.Code embeds the instructor MacID and term, so it is not a display code.',
  },
  contentRoot: {
    capability: 'contentRoot',
    template: '/d2l/api/le/{le}/{orgUnitId}/content/root/',
    verified: true,
    fallback: 'dom-scrape',
    note: 'Structure holds depth-1 stubs only: {Id,Title,ShortTitle,Type,LastModifiedDate}, no nested Structure and no Description. Every submodule needs its own walk.',
  },
  moduleStructure: {
    capability: 'moduleStructure',
    template: '/d2l/api/le/{le}/{orgUnitId}/content/modules/{moduleId}/structure/',
    verified: true,
    fallback: 'dom-scrape',
    note: 'Load-bearing, not a fallback, because contentRoot does not inline submodules. Topics carry the real filename in Url.',
  },
  fileDownload: {
    capability: 'fileDownload',
    template: '/d2l/le/content/{orgUnitId}/topics/files/download/{topicId}/DirectFileTopicDownload',
    verified: true,
    fallback: 'skip',
    note: 'Serves bytes with Content-Disposition. Step 8 watched it write a 74494-byte .docx whose filename matched the topic Url basename exactly.',
  },
  dropboxFolders: {
    capability: 'dropboxFolders',
    template: '/d2l/api/le/{le}/{orgUnitId}/dropbox/folders/',
    verified: true,
    fallback: 'dom-scrape',
    note: 'Student role sees -1 for every instructor counter (TotalFiles, TotalUsersWithFeedback). Treat -1 as unknown, never as a count.',
  },
  dropboxSubmissions: {
    capability: 'dropboxSubmissions',
    template: '/d2l/api/le/{le}/{orgUnitId}/dropbox/folders/{folderId}/submissions/',
    verified: true,
    fallback: 'skip',
    note: 'Own submissions readable as a student, with FileId/FileName/Size. Feedback was null in every folder observed, so the feedback payload shape is still unverified.',
  },
  dropboxFolderAttachment: {
    capability: 'dropboxFolderAttachment',
    template: '/d2l/api/le/{le}/{orgUnitId}/dropbox/folders/{folderId}/attachments/{fileId}',
    verified: false,
    fallback: 'skip',
    note: 'UNVERIFIED: no observed folder carried an attachment, so this is the documented route rather than a watched one. Step 8 settles it.',
  },
  dropboxSubmissionFile: {
    capability: 'dropboxSubmissionFile',
    template:
      '/d2l/api/le/{le}/{orgUnitId}/dropbox/folders/{folderId}/submissions/{submissionId}/files/{fileId}',
    verified: true,
    fallback: 'skip',
    note: 'Step 8 watched it write a submitted file whose byte count matched the Size the API reported exactly — a 200 alone would not have proved that.',
  },
  dropboxFeedbackFile: {
    capability: 'dropboxFeedbackFile',
    template:
      '/d2l/api/le/{le}/{orgUnitId}/dropbox/folders/{folderId}/feedback/{entityType}/{entityId}/attachments/{fileId}',
    verified: false,
    fallback: 'skip',
    note: 'UNVERIFIED twice over: no graded item existed, so neither the feedback payload nor this route was observed.',
  },
  quizzes: {
    capability: 'quizzes',
    template: '/d2l/api/le/{le}/{orgUnitId}/quizzes/',
    verified: false,
    fallback: 'skip',
    note: 'UNVERIFIED: written from D2L\'s documented QuizReadData (QuizId, Name, DueDate). Read only for due dates.',
  },
  calendarEvents: {
    capability: 'calendarEvents',
    template: '/d2l/api/le/{le}/{orgUnitId}/calendar/events/myEvents/?startDateTime={from}&endDateTime={to}',
    verified: false,
    fallback: 'skip',
    note: 'UNVERIFIED: written from D2L\'s documented event shape (CalendarEventId, Title, StartDateTime). Read only for due dates; unassociated events need a deadline word in the title.',
  },
  news: {
    capability: 'news',
    template: '/d2l/api/le/{le}/{orgUnitId}/news/',
    verified: true,
    fallback: 'dom-scrape',
    note: 'Announcements. Body.Html is archived as HTML; Attachments was empty in every item observed.',
  },
  newsAttachment: {
    capability: 'newsAttachment',
    template: '/d2l/api/le/{le}/{orgUnitId}/news/{newsId}/attachments/{fileId}',
    verified: true,
    fallback: 'skip',
    note: 'Announcements do carry attachments — recon happened to look at a course where none did. Watched to write Calculus_I__L3.pdf at 262233 bytes, exactly the Size the API reported.',
  },
  discussionForums: {
    capability: 'discussionForums',
    template: '/d2l/api/le/{le}/{orgUnitId}/discussions/forums/',
    verified: true,
    fallback: 'skip',
    note: 'Per-course, not per-role: one course returned {"Errors":[{"Message":"Not Authorized"}]} and another returned an empty list for the same user. A 403 here means the tool is switched off for that course and the crawler must continue, not fail.',
  },
  discussionTopics: {
    capability: 'discussionTopics',
    template: '/d2l/api/le/{le}/{orgUnitId}/discussions/forums/{forumId}/topics/',
    verified: true,
    fallback: 'skip',
    note: 'ENGINEER 1EE0 exposed a forum on 2026-09-21 and this returned 7 topics.',
  },
  discussionPosts: {
    capability: 'discussionPosts',
    template: '/d2l/api/le/{le}/{orgUnitId}/discussions/forums/{forumId}/topics/{topicId}/posts/',
    verified: true,
    fallback: 'skip',
    note: 'Responds 200 with an empty array on a topic with no replies. The route is reachable; the populated post shape is still unobserved.',
  },
});

export type UrlParams = Readonly<Record<string, string | number>>;

/** Fill a template. Throws when a hole has no value, so a typo cannot become a 404. */
export function expand(template: string, params: UrlParams): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = params[key];
    if (value === undefined) throw new Error(`missing url parameter "${key}" for ${template}`);
    return encodeURIComponent(String(value));
  });
}

export function endpointUrl(
  capability: Capability,
  params: UrlParams,
  origin: string = AVENUE_ORIGIN,
): string {
  const spec = ENDPOINTS[capability];
  const merged = { ...DEFAULT_API_VERSIONS, ...params };
  return `${origin}${expand(spec.template, merged)}`;
}

/** Capabilities still running on assumption rather than observation. */
export function unverifiedCapabilities(): Capability[] {
  return (Object.keys(ENDPOINTS) as Capability[]).filter((key) => !ENDPOINTS[key].verified);
}
