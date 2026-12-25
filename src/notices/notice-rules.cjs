'use strict';

// The rules for a notice that need no database, shared by the desktop's SQLite store and the iPhone's in-memory one.

const { clipSummary } = require('./text.cjs');

const STATUSES = Object.freeze(['unread', 'read', 'dismissed']);
// Who wrote a summary, and whether the AI marked the post as one the student can skim. Local to this computer.
const SUMMARY_BY = Object.freeze(['ai', 'text']);
const PRIORITIES = Object.freeze(['normal', 'low']);
const MAX_TITLE = 200;
const MAX_COURSE = 60;
const MAX_URL = 500;

class NoticeError extends Error {}

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isoOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new NoticeError('A notice time must be an ISO 8601 date.');
  return new Date(time).toISOString();
};
function cleanUrl(value) {
  if (value === null || value === undefined || value === '') return null;
  let url;
  try { url = new URL(String(value)); } catch { throw new NoticeError('A notice link must be a web address.'); }
  if (url.protocol !== 'https:' || url.href.length > MAX_URL) throw new NoticeError('A notice link must be a short https address.');
  return url.href;
}

// The content group as it is stored: every field cleaned the same way for local and replicated notices.
function cleanContent(input) {
  const title = text(input.title, MAX_TITLE);
  if (!title) throw new NoticeError('A notice needs a title.');
  return {
    course: text(input.course, MAX_COURSE), title, summary: clipSummary(input.summary),
    readFull: Boolean(input.readFull), postedAt: isoOrNull(input.postedAt), url: cleanUrl(input.url),
    summaryBy: SUMMARY_BY.includes(input.summaryBy) ? input.summaryBy : 'text',
    priority: PRIORITIES.includes(input.priority) ? input.priority : 'normal',
  };
}

// A notice from another device, checked before it is stored.
function checkedNotice(remote) {
  if (!remote || typeof remote !== 'object' || typeof remote.id !== 'string' || !remote.id) throw new NoticeError('A replicated notice needs an id.');
  if (!STATUSES.includes(remote.status)) throw new NoticeError('A replicated notice has an unknown status.');
  return { ...remote, ...cleanContent(remote), sourceKey: `replica:${remote.id}` };
}

module.exports = { STATUSES, NoticeError, cleanContent, checkedNotice };
