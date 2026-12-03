'use strict';

// Plain-code title tidying for Child's Math and LON-CAPA, so cards from every site read alike.
// No AI: the same input always gives the same output, and running it twice changes nothing.
const SMALL_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs']);
const SHORT_ACRONYM = 2;
const ACRONYMS = new Set(['PDF', 'MCQ', 'TBA', 'PRS']);

const capitalise = (word) => word.charAt(0).toUpperCase() + word.slice(1);

function titleCase(text, { upper }) {
  return text.split(' ').map((word, index) => {
    if (!/[a-z]/i.test(word)) return word;
    // In an all-caps title a short word is probably an acronym (HW, PDF); two letters or a listed one, so it stays.
    if (upper && /^[A-Z]+$/.test(word) && (word.length <= SHORT_ACRONYM || ACRONYMS.has(word))) return word;
    const lower = word.toLowerCase();
    if (index > 0 && SMALL_WORDS.has(lower)) return lower;
    return lower.replace(/(^|[-/(])([a-z])/g, (_, lead, letter) => lead + letter.toUpperCase());
  }).join(' ');
}

function tidyTitle(raw) {
  let title = String(raw ?? '').replace(/\s+/g, ' ').trim().replace(/[\s:;,.\-\u2013\u2014]+$/, '');
  if (!title) return '';
  const letters = title.replace(/[^a-z]/gi, '');
  const isLower = letters === letters.toLowerCase();
  const isUpper = letters.length > 1 && letters === letters.toUpperCase();
  if (isLower || isUpper) title = titleCase(title, { upper: isUpper });
  title = title
    .replace(/\bmid[\s-]?term\b/gi, 'Midterm')
    // "Lab #3" and "Assignment No. 3" read as "Lab 3" and "Assignment 3"; a lone "No. 3" is left alone.
    .replace(/(?<=\S\s)(?:#|no\.?)\s*(?=\d)/gi, '')
    // "Assignment 06" is "Assignment 6". Only a short number standing alone after a space: codes (1D03, C02),
    // question numbers (Q05), clock times (0800), dates and times keep their zeros.
    .replace(/(?<=\s)0+(\d{1,2})\b(?![:\-/.]\d)/g, '$1');
  return capitalise(title);
}

module.exports = { tidyTitle };
