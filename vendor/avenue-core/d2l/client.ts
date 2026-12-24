/**
 * The only thing in the codebase that performs a D2L request.
 *
 * It rides the browser's existing Brightspace session: recon confirmed the session
 * cookie alone authenticates `/d2l/api/` routes, with no bearer token and no
 * XSRF header on GETs. Nothing here handles credentials, and nothing here
 * should ever start a login flow.
 */

import type { Capability, UrlParams } from './endpoints.js';
import { AVENUE_ORIGIN, endpointUrl } from './endpoints.js';
import { isNotAuthorized, nextBookmark } from './wire.js';

export interface HttpResponse {
  readonly status: number;
  readonly body: string;
}

/** Narrow port so the crawler runs in plain Node against recorded fixtures. */
export interface HttpPort {
  get(url: string): Promise<HttpResponse>;
}

/**
 * A capability that is switched off for a course, as opposed to one that failed.
 * Recon found discussions returning 403 on one enrolled course and an empty list
 * on another for the same user, so this is an ordinary outcome, not an error.
 */
export const UNAVAILABLE = Symbol('capability unavailable for this course');
export type Fetched = unknown | typeof UNAVAILABLE;

export interface ClientOptions {
  readonly origin?: string;
  /** Milliseconds to wait between requests, so a crawl stays polite. */
  readonly pauseMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_PAUSE_MS = 120;

export class D2LClient {
  readonly #http: HttpPort;
  readonly #origin: string;
  readonly #pauseMs: number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(http: HttpPort, options: ClientOptions = {}) {
    this.#http = http;
    this.#origin = options.origin ?? AVENUE_ORIGIN;
    this.#pauseMs = options.pauseMs ?? DEFAULT_PAUSE_MS;
    this.#sleep =
      options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  async #getJson(url: string): Promise<Fetched> {
    if (this.#pauseMs > 0) await this.#sleep(this.#pauseMs);
    const response = await this.#http.get(url);
    if (response.status === 403 || response.status === 404) return UNAVAILABLE;
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`GET ${url} failed with ${response.status}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body);
    } catch {
      // An HTML body here means the session lapsed and D2L served the login page.
      throw new Error(`GET ${url} returned a non-JSON body; the Brightspace session may have expired`);
    }
    // A 200 can still carry the "tool switched off" payload.
    return isNotAuthorized(parsed) ? UNAVAILABLE : parsed;
  }

  fetch(capability: Capability, params: UrlParams = {}): Promise<Fetched> {
    return this.#getJson(endpointUrl(capability, params, this.#origin));
  }

  /**
   * Follows `PagingInfo.Bookmark` to the end. Every page is returned so the
   * caller can parse them uniformly; an unavailable capability yields nothing.
   */
  async fetchAllPages(capability: Capability, params: UrlParams = {}): Promise<unknown[]> {
    const pages: unknown[] = [];
    let bookmark: string | null = null;
    for (;;) {
      const url = endpointUrl(capability, params, this.#origin);
      const separator = url.includes('?') ? '&' : '?';
      const paged = bookmark === null ? url : `${url}${separator}bookmark=${encodeURIComponent(bookmark)}`;
      const page = await this.#getJson(paged);
      if (page === UNAVAILABLE) return pages;
      pages.push(page);
      bookmark = nextBookmark(page);
      if (bookmark === null) return pages;
    }
  }
}
