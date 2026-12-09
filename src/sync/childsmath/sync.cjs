'use strict';

const { parseRows, assignmentRows, discoverLinks } = require('./parse.cjs');
const { SessionExpired } = require('../../session/expired.cjs');
const { snapshot, recordItems } = require('../ledger.cjs');

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const normalise = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function courseChoices(page) {
  const labels = new Map((page.links || []).map((link) => {
    try { return [new URL(link.href, page.url).href.split('#')[0], clean(link.text)]; }
    catch { return null; }
  }).filter(Boolean));
  return discoverLinks(page.links || [], page.url).map((id, index) => ({
    id, name: labels.get(id) || `Course ${index + 1}`, label: labels.get(id) || '',
  }));
}

// `visit(url)` loads a page in the signed-in session and returns { url, title, signedOut, rows, links, html }.
// A signed-out page anywhere stops the sync: skipping it would quietly drop that course's deadlines.
async function runChildsMathSync({ visit, home, ledgerFile, captureDir, followed = null, log = () => {}, now = () => new Date() }) {
  const first = await visit(home);
  if (first.signedOut) throw new SessionExpired("Child's Math", "Not signed in to Child's Math.");
  const pages = [first];
  const courseOptions = courseChoices(first).filter(({ id }) => !followed || followed.includes(id));
  for (const { id: url, label } of courseOptions) {
    const page = await visit(url);
    if (page.signedOut) throw new SessionExpired("Child's Math", "Child's Math signed out during the sync.");
    pages.push(label ? { ...page, title: `${label} - ${page.title || ''}`.trim() } : page);
  }
  for (const [index, page] of pages.entries()) await snapshot(captureDir, index, page);

  const found = new Map();
  for (const page of pages) {
    for (const item of parseRows([...(page.rows || []), ...assignmentRows(page.html)], { now: now(), source: page.url })) {
      found.set(`${normalise(page.title || page.url)}|${normalise(item.title)}`, { ...item, page: page.title || '', heading: page.heading });
    }
  }

  const { added, changed } = await recordItems({ found, ledgerFile, label: "Child's Math", now: now() });

  if (found.size === 0) log(`Child's Math: read ${pages.length} pages but found no dated items. The pages are saved in ${captureDir} so the parser can be fitted to them.`, 'error');
  return { pages: pages.length, courseOptions, items: [...found.values()], added, changed, captureDir };
}

function summarize(result) {
  if (result.items.length === 0) return `Child's Math: read ${result.pages} pages, no deadlines recognised.`;
  return `Child's Math: ${result.items.length} deadlines, ${result.added.length} new, ${result.changed.length} changed.`;
}

module.exports = { runChildsMathSync, summarize, courseChoices };
