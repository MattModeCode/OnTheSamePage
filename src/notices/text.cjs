'use strict';

const crypto = require('node:crypto');

const MAX_SUMMARY = 160;
const HASH = /^[0-9a-f]{64}$/;

// Lower case, letters and digits only, single spaces: edits to spacing or punctuation do not count as new text.
const normaliseText = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const textHash = (text) => crypto.createHash('sha256').update(normaliseText(text)).digest('hex');

// What "the same text" means: same course, same title and same body. Two posts with one body in different
// courses (or under different titles) are different items.
const readHash = ({ course, title, text }) => crypto.createHash('sha256')
  .update(`${normaliseText(course)}\n${normaliseText(title)}\n${normaliseText(text)}`).digest('hex');

function clipSummary(text, limit = MAX_SUMMARY) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1).trimEnd()}…`;
}

function firstSentence(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  const match = /^.*?[.!?](?=\s|$)/.exec(flat);
  return clipSummary(match ? match[0] : flat);
}

module.exports = { normaliseText, textHash, readHash, clipSummary, firstSentence, HASH, MAX_SUMMARY };
