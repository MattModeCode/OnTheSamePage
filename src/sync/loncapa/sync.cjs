'use strict';

const { parseNavRows, studentRoles } = require('./parse.cjs');
const { snapshot, recordItems } = require('../ledger.cjs');
const { SessionExpired } = require('../../session/expired.cjs');

const normalise = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// The course contents with every homework resource listed, folders opened.
const CONTENTS = ['/adm/navmaps?showOnlyHomework=1', '/adm/navmaps'];

// `visit(url)` loads a page in the signed-in LON-CAPA session and returns
// { url, title, signedOut, rows: [{ cells, link }], links, html }. Visiting a role's link selects that course.
async function runLoncapaSync({ visit, home, ledgerFile, captureDir, followed = null, log = () => {}, now = () => new Date() }) {
  const roles = await visit(home);
  if (roles.signedOut) throw new SessionExpired('LON-CAPA', 'Not signed in to LON-CAPA.');
  const origin = new URL(roles.url).origin;
  const courses = studentRoles(roles.html, roles.url);
  // With a single role LON-CAPA may already have entered the course, so there is nothing to pick.
  const targets = courses.length ? courses.filter(({ role }) => !followed || followed.includes(role)) : [{ url: null, label: '' }];
  const pages = [roles];
  const found = new Map();
  for (const course of targets) {
    if (course.url) await visit(course.url);
    for (const path of CONTENTS) {
      const page = await visit(`${origin}${path}`);
      if (page.signedOut) throw new SessionExpired('LON-CAPA', 'LON-CAPA signed out during the sync.');
      pages.push(page);
      const label = [course.label, page.title].filter(Boolean).join(' - ');
      // The navmaps URL and title can be identical across two roles.
      const pageKey = courses.length > 1 ? [label, course.role].filter(Boolean).join(' - ') : label;
      const items = parseNavRows(page.rows, { now: now(), source: page.url, page: label });
      for (const item of items) {
        found.set(`${normalise(pageKey)}|${normalise(item.title)}`, {
          ...item, pageKey, heading: page.heading,
          courseTitle: course.displayName || (!courses.length ? roles.title : ''), role: course.role,
        });
      }
      if (items.length) break;
    }
  }
  for (const [index, page] of pages.entries()) await snapshot(captureDir, index, page);
  const { added, changed } = await recordItems({ found, ledgerFile, label: 'LON-CAPA', now: now() });
  if (found.size === 0) log(`LON-CAPA: read ${pages.length} pages but found no due dates. The pages are saved in ${captureDir} so the parser can be fitted to them.`, 'error');
  const courseOptions = targets.filter(({ role }) => role).map(({ role, displayName }) => ({ id: role, label: displayName }));
  return { pages: pages.length, courses: targets.length, courseOptions, items: [...found.values()], added, changed, captureDir };
}

function summarize(result) {
  if (result.items.length === 0) return `LON-CAPA: read ${result.pages} pages, no deadlines recognised.`;
  return `LON-CAPA: ${result.items.length} deadlines, ${result.added.length} new, ${result.changed.length} changed.`;
}

function courseChoices(page) {
  return studentRoles(page.html, page.url).map(({ role, displayName }, index) => ({ id: role, name: displayName || `Course ${index + 1}` }));
}

module.exports = { runLoncapaSync, summarize, courseChoices };
