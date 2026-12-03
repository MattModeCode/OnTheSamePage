/**
 * Walks one course into a flat list of topics.
 *
 * Shaped by two recon findings. `content/root/` returns depth-1 stubs only, so
 * the content walk is genuinely recursive and costs one request per module. And
 * a capability can be switched off per course, so an unavailable section is
 * skipped and the rest of the course still syncs.
 */

import type { Course, CrawlOutcome, Deadline, Settings, Topic } from '../types.js';
import type { D2LClient, Fetched } from './client.js';
import { UNAVAILABLE } from './client.js';
import { AVENUE_ORIGIN, type Capability, type UrlParams } from './endpoints.js';
import { SkipLedger } from './ledger.js';
import {
  parseAnnouncements,
  parseAssignmentFolders,
  parseCalendarDeadlines,
  ignoredCalendarTitles,
  parseQuizDeadlines,
  parseRootModules,
  parseCourses,
  parseDiscussionTopics,
  parseForums,
  parsePosts,
  parseStructure,
  parseSubmissions,
  unsubmittedUser,
  whoAmIUser,
  latestSubmissionDate,
  toContentTopic,
  type StructureItem,
} from './wire.js';

/** Depth limit. A cycle in D2L's module graph would otherwise crawl forever. */
const MAX_MODULE_DEPTH = 12;

export interface CrawlerOptions {
  readonly origin?: string;
  readonly kinds?: Settings['kinds'];
}

export class D2LCrawler {
  readonly #client: D2LClient;
  readonly #origin: string | undefined;
  readonly #kinds: Settings['kinds'] | undefined;
  #userId?: Promise<string | null>;

  constructor(client: D2LClient, options: CrawlerOptions = {}) {
    this.#client = client;
    this.#origin = options.origin;
    this.#kinds = options.kinds;
  }

  #wants(kind: Topic['kind']): boolean {
    return this.#kinds === undefined || this.#kinds[kind];
  }

  async listCourses(): Promise<readonly Course[]> {
    const pages = await this.#client.fetchAllPages('enrollments');
    const ledger = new SkipLedger();
    return pages.flatMap((page) => parseCourses(page, ledger));
  }

  /**
   * The full result of one course's crawl: what it found AND what it could not
   * reach. The second half used to be discarded, which made an unreadable
   * course indistinguishable from an empty one.
   */
  async crawlCourse(course: Course, { includeFiles = true } = {}): Promise<CrawlOutcome> {
    const orgUnitId = course.orgUnitId;
    const ledger = new SkipLedger();
    const topics: Topic[] = [];
    if (includeFiles) topics.push(...(await this.#crawlContent(orgUnitId, ledger)));
    topics.push(...(await this.#crawlAnnouncements(orgUnitId, ledger)));
    const deadlines: Deadline[] = [];
    const ignored: string[] = [];
    topics.push(...(await this.#crawlAssignments(orgUnitId, ledger, deadlines, ignored, includeFiles)));
    deadlines.push(...(await this.#crawlDueDates(orgUnitId, ledger, ignored)));
    if (includeFiles) topics.push(...(await this.#crawlDiscussions(orgUnitId, ledger)));
    return {
      topics: topics.filter((topic) => this.#wants(topic.kind)),
      skips: ledger.entries,
      deadlines: deadlines.map((item) => this.#withUrl(item)),
      ignored,
    };
  }

  /**
   * Only what deadlines need: assignment folders with own submissions, quizzes and the
   * course calendar. No content tree, no announcements, no discussions, no downloads.
   */
  async crawlDeadlines(course: Course): Promise<CrawlOutcome> {
    const orgUnitId = course.orgUnitId;
    const ledger = new SkipLedger();
    const deadlines: Deadline[] = [];
    const ignored: string[] = [];
    await this.#crawlAssignments(orgUnitId, ledger, deadlines, ignored, false);
    deadlines.push(...(await this.#crawlDueDates(orgUnitId, ledger, ignored)));
    return { topics: [], skips: ledger.entries, deadlines: deadlines.map((item) => this.#withUrl(item)), ignored };
  }

  /** The deadline's own page on Avenue, from the ids in its key. */
  #withUrl(deadline: Deadline): Deadline {
    const origin = this.#origin ?? AVENUE_ORIGIN;
    const { orgUnitId } = deadline;
    const [kind, ...rest] = deadline.id.split('-');
    const key = rest.join('-');
    const pages: Record<string, string> = {
      dropbox: `/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=${orgUnitId}&db=${key}`,
      quiz: `/d2l/lms/quizzing/user/quiz_summary.d2l?ou=${orgUnitId}&qi=${key}`,
      calendar: `/d2l/le/calendar/${orgUnitId}/event/${key}/detailsview`,
    };
    const page = pages[kind ?? ''];
    return page === undefined ? deadline : { ...deadline, url: `${origin}${page}` };
  }

  async listTopics(course: Course): Promise<readonly Topic[]> {
    return (await this.crawlCourse(course)).topics;
  }

  async #crawlContent(orgUnitId: string, ledger: SkipLedger): Promise<Topic[]> {
    const root = await this.#client.fetch('contentRoot', { orgUnitId });
    if (root === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'contentRoot');
      return [];
    }
    const topics: Topic[] = [];
    // Each root module is resolved through moduleStructure rather than through
    // its own inlined Structure. A topic sitting directly under a top-level
    // module appears there only as a stub with no TopicType and no Url, and
    // walking the stubs silently dropped every such file.
    for (const module of parseRootModules(root, ledger)) {
      await this.#walk(orgUnitId, [module], [], topics, 0, ledger);
    }
    return topics;
  }

  async #walk(
    orgUnitId: string,
    items: readonly StructureItem[],
    modulePath: readonly string[],
    sink: Topic[],
    depth: number,
    ledger: SkipLedger,
  ): Promise<void> {
    for (const item of items) {
      if (item.kind === 'topic') {
        const topic = toContentTopic(item, orgUnitId, modulePath, this.#origin, ledger);
        if (topic !== null) sink.push(topic);
        continue;
      }
      if (depth >= MAX_MODULE_DEPTH) {
        ledger.note('depth-limit', `module ${item.id}`);
        continue;
      }
      const structure = await this.#client.fetch('moduleStructure', {
        orgUnitId,
        moduleId: item.id,
      });
      if (structure === UNAVAILABLE) {
        // The whole subtree under this module is now missing from the crawl.
        ledger.note('module-unreadable', `module ${item.id}`);
        continue;
      }
      await this.#walk(
        orgUnitId,
        parseStructure(structure, ledger),
        [...modulePath, item.title],
        sink,
        depth + 1,
        ledger,
      );
    }
  }

  async #crawlAnnouncements(orgUnitId: string, ledger: SkipLedger): Promise<Topic[]> {
    const news = await this.#client.fetch('news', { orgUnitId });
    if (news === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'news');
      return [];
    }
    return parseAnnouncements(news, orgUnitId, this.#origin);
  }

  async #crawlAssignments(
    orgUnitId: string,
    ledger: SkipLedger,
    deadlines: Deadline[],
    ignored: string[],
    withTopics: boolean,
  ): Promise<Topic[]> {
    const raw = await this.#client.fetch('dropboxFolders', { orgUnitId });
    if (raw === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'dropboxFolders');
      return [];
    }
    const topics: Topic[] = [];
    for (const folder of parseAssignmentFolders(raw, orgUnitId, this.#origin)) {
      if (withTopics) topics.push(...folder.attachments);
      const submissions = await this.#client.fetch('dropboxSubmissions', {
        orgUnitId,
        folderId: folder.id,
      });
      if (submissions === UNAVAILABLE) {
        ledger.note('capability-unavailable', `dropboxSubmissions folder ${folder.id}`);
      }
      if (folder.dueDate !== null) {
        const submittedAt =
          submissions === UNAVAILABLE ? null : latestSubmissionDate(submissions);
        const resetUser = submittedAt === null ? unsubmittedUser(submissions) : null;
        if (resetUser !== null) this.#userId ??= this.#optional('whoami', {}).then(whoAmIUser);
        const reset = resetUser !== null && resetUser === await this.#userId;
        deadlines.push({
          id: `dropbox-${folder.id}`,
          orgUnitId,
          title: folder.name,
          dueAt: folder.dueDate,
          ...(submittedAt !== null || reset ? { submittedAt } : {}),
        });
      } else {
        ignored.push(`${folder.name} (assignment folder with no due date)`);
      }
      if (withTopics && submissions !== UNAVAILABLE) {
        topics.push(...parseSubmissions(submissions, orgUnitId, folder.id, folder.name, this.#origin));
      }
    }
    return topics;
  }

  /** A route nobody has watched respond: any 4xx means "not offered here", while a lapsed session still throws. */
  async #optional(capability: Capability, params: UrlParams): Promise<Fetched> {
    try {
      return await this.#client.fetch(capability, params);
    } catch (error) {
      if (error instanceof Error && /failed with 4\d\d/.test(error.message)) return UNAVAILABLE;
      throw error;
    }
  }

  /** Quiz and course-calendar due dates. Both are unverified routes, so a refusal just skips them. */
  async #crawlDueDates(orgUnitId: string, ledger: SkipLedger, ignored: string[]): Promise<Deadline[]> {
    const found: Deadline[] = [];
    const quizzes = await this.#optional('quizzes', { orgUnitId });
    if (quizzes === UNAVAILABLE) ledger.note('capability-unavailable', 'quizzes');
    else found.push(...parseQuizDeadlines(quizzes).map((item) => ({ ...item, orgUnitId })));
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const events = await this.#optional('calendarEvents', {
      orgUnitId,
      from: new Date(now - 7 * day).toISOString(),
      to: new Date(now + 180 * day).toISOString(),
    });
    if (events === UNAVAILABLE) ledger.note('capability-unavailable', 'calendarEvents');
    else {
      found.push(...parseCalendarDeadlines(events).map((item) => ({ ...item, orgUnitId })));
      ignored.push(...ignoredCalendarTitles(events).map((title) => `${title} (calendar entry)`));
    }
    return found;
  }

  async #crawlDiscussions(orgUnitId: string, ledger: SkipLedger): Promise<Topic[]> {
    const raw = await this.#client.fetch('discussionForums', { orgUnitId });
    if (raw === UNAVAILABLE) {
      ledger.note('capability-unavailable', 'discussionForums');
      return [];
    }
    const topics: Topic[] = [];
    for (const forum of parseForums(raw)) {
      const rawTopics = await this.#client.fetch('discussionTopics', {
        orgUnitId,
        forumId: forum.id,
      });
      if (rawTopics === UNAVAILABLE) {
        ledger.note('capability-unavailable', `discussionTopics forum ${forum.id}`);
        continue;
      }
      for (const discussion of parseDiscussionTopics(rawTopics)) {
        const posts = await this.#client.fetch('discussionPosts', {
          orgUnitId,
          forumId: forum.id,
          topicId: discussion.id,
        });
        if (posts === UNAVAILABLE) {
          ledger.note('capability-unavailable', `discussionPosts topic ${discussion.id}`);
          continue;
        }
        topics.push(...parsePosts(posts, orgUnitId, forum.name, discussion.name));
      }
    }
    return topics;
  }
}
