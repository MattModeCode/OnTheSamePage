'use strict';

const DISCIPLINES = { childsmath: 'Math', loncapa: 'Physics' };
const SUFFIX = '[0-9][A-Z][A-Z0-9][0-9]';
const SEPARATOR = '[\\s_-]*';
const FULL_CODE = new RegExp(`^([A-Z]{2,12})${SEPARATOR}(${SUFFIX})$`, 'i');
const SUBJECT_CODE = new RegExp(`\\b(MATH|PHYSICS|PHYS)${SEPARATOR}(${SUFFIX})(?![A-Z0-9])`, 'gi');
const OTHER_CODE = new RegExp(`\\b([A-Z]{2,12})${SEPARATOR}(${SUFFIX})(?![A-Z0-9])`, 'g');
const BARE_CODE = new RegExp(`(?:^|[^A-Z0-9])(${SUFFIX})(?![A-Z0-9])`, 'gi');
const clean = (value) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const family = (dept) => dept.toUpperCase().replace(/^PHYSICS$/, 'PHYS');
const identity = (dept, number) => `${family(dept)} ${number.toUpperCase()}`;
const distinct = (values) => [...new Set(values.filter(Boolean))];

function urlText(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    return [url.hostname, decodeURIComponent(url.pathname), url.searchParams.get('course'), url.searchParams.get('courseCode')].filter(Boolean).join(' ');
  } catch { return ''; }
}

function knownCodes(entries) {
  const codes = new Map();
  for (const entry of entries) {
    const label = clean(typeof entry === 'string' ? entry : entry.code || entry.folder);
    const match = label.match(FULL_CODE);
    if (match) {
      const [, dept, number] = match;
      const key = identity(dept, number);
      if (!codes.has(key)) codes.set(key, `${dept.toUpperCase()} ${number.toUpperCase()}`);
    }
  }
  return codes;
}

function codesIn(values, source, known) {
  const hits = new Map();
  const add = (dept, number) => {
    const key = identity(dept, number);
    hits.set(key, known.get(key) || key);
  };
  for (const value of values) {
    const text = clean(value);
    // Treat underscores as separators in URL slugs and enrolment labels.
    const words = text.replaceAll('_', ' ');
    for (const [, dept, number] of words.matchAll(SUBJECT_CODE)) add(dept, number);
    if (!DISCIPLINES[source]) {
      for (const [, dept, number] of words.matchAll(OTHER_CODE)) add(dept, number);
    }
    const upper = words.toUpperCase();
    for (const [key, label] of known) {
      const [dept, number] = label.split(' ');
      if (new RegExp(`\\b${dept}${SEPARATOR}${number}(?![A-Z0-9])`).test(upper)) hits.set(key, label);
    }
    for (const [, bare] of words.matchAll(BARE_CODE)) {
      const number = bare.toUpperCase();
      // A numbered course already associated with a department is not additional evidence.
      if ([...hits.keys()].some((code) => code.endsWith(` ${number}`))) continue;
      const candidates = [...known.keys()].filter((key) => key.endsWith(` ${number}`)
        && (!DISCIPLINES[source] || key.startsWith(source === 'childsmath' ? 'MATH ' : 'PHYS ')));
      for (const candidate of candidates) hits.set(candidate, known.get(candidate));
      if (!candidates.length && source !== 'loncapa' && /^1Z[AC]3$/.test(number)) add('MATH', number);
      if (!candidates.length && source === 'loncapa' && /\b(?:macphys|phys(?:ics)?)[\s/_-]/i.test(words)) add('PHYS', number);
    }
  }
  return [...hits.values()];
}

function pageCodes(values, source, known, mapped = []) {
  const hits = codesIn(values, source, known);
  // This course tab cross-lists 1A03 and 1ZA3. Use an enrolled code when the list distinguishes them.
  if (source === 'childsmath' && hits.length === 2 && hits.includes('MATH 1A03') && hits.includes('MATH 1ZA3')
    && values.some((value) => /\b1A03(?:\s*\/\s*|\s+)1ZA3\b/i.test(value))) {
    if (mapped.length === 1 && hits.includes(mapped[0])) return mapped;
    const enrolled = hits.filter((code) => known.has(code));
    return enrolled.length ? enrolled : hits;
  }
  return hits;
}

function pathCourses(values, source, known) {
  const urls = values.map(urlText);
  const hits = codesIn(urls, source, known);
  if (source === 'childsmath') {
    // Child's Math uses e.g. /childsa/forms/1zcStuff/student_admin.php.
    for (const url of urls) {
      for (const [, short] of url.matchAll(/\/(1z[ac])stuff\//gi)) {
        hits.push(`MATH ${short.toUpperCase()}3`);
      }
    }
  }
  return distinct(hits);
}

function resolveCourse(item, config = {}) {
  const supplied = clean(item.course);
  if (supplied) return supplied;
  const { source } = item;
  const fallback = Object.hasOwn(DISCIPLINES, source) ? DISCIPLINES[source] : '';
  const entries = [...(config.courses || []), ...(config.knownCourses || [])];
  const listed = knownCodes(entries);
  const known = knownCodes([...entries, ...(config.boardCourses || [])]);

  const direct = codesIn([item.title, item.text, urlText(item.url)], source, known);
  if (direct.length) return direct.length === 1 ? direct[0] : fallback;

  const storedPage = item.sourceKey?.match(/^(?:childsmath|loncapa):([^|]*)\|/)?.[1];
  const mappedPage = pathCourses([item.page, item.pageUrl, item.url], source, known);
  const page = distinct([
    ...pageCodes([item.page, item.heading, item.courseTitle, item.role, storedPage], source, known, mappedPage),
    ...mappedPage,
  ]);
  if (page.length) return page.length === 1 ? page[0] : fallback;

  if (source === 'avenue') {
    const orgUnitId = item.sourceKey?.match(/^avenue:(\d+)(?:[:/]|$)/)?.[1];
    const mapped = distinct(entries.filter((entry) => orgUnitId && String(entry.orgUnitId) === orgUnitId)
      .map((entry) => clean(entry.folder || entry.code || entry.name)));
    return mapped.length === 1 ? mapped[0] : '';
  }

  if (!fallback) return '';
  const settings = source === 'childsmath' ? config.childsMath : config.loncapa;
  const configured = clean(settings?.course);
  const followed = config.courseOptions || config.followedCourseApps?.[source] || [];
  const choices = followed.map((entry) => {
    const mapped = pathCourses([entry.id || entry], source, known);
    return distinct([...pageCodes([entry.label || entry], source, known, mapped), ...mapped]);
  });
  const candidates = distinct([configured, ...choices.flat()].map((value) => {
    const match = value.match(FULL_CODE);
    return match ? known.get(identity(match[1], match[2])) || identity(match[1], match[2]) : value;
  }));
  if (candidates.length > 1 || (choices.length > 1 && choices.some((choice) => choice.length !== 1))) return fallback;
  // A known code retains its configured display spelling, e.g. PHYSICS 1D03.
  if (candidates.length === 1) return configured || candidates[0];
  const prefix = source === 'childsmath' ? 'MATH ' : 'PHYS ';
  const byDiscipline = (codes) => [...codes].filter(([key]) => key.startsWith(prefix)).map(([, label]) => label);
  const enrolled = byDiscipline(listed);
  const subjects = enrolled.length ? enrolled : byDiscipline(known);
  return subjects.length === 1 ? subjects[0] : fallback;
}

// A section or the term of a two-term course, written onto the code: 1E03C01, 1P13A.
const GLUED_SECTION = new RegExp(`(${SUFFIX})(?:[AB]|[A-Z][0-9]{2})(?![A-Z0-9])`, 'g');

// Reads each ticket's course as one code, so every spelling of a course shares a key: { key, name }, or null unless
// there is exactly one code. ENG 1P13 and ENGINEER 1P13 are one course, under the saved key if there is one, unless the
// course sites use both codes, like CHEM 2A03 and CHEMBIO 2A03.
// shortcut: McMaster-style codes only, like the rest of this file; widen SUFFIX for other schools' codes.
function courseCodes(cards, saved = []) {
  const plain = ({ course }) => clean(course).toUpperCase().replace(GLUED_SECTION, '$1');
  const known = knownCodes(cards.map(plain).sort((a, b) => b.length - a.length));
  const read = (card) => {
    const codes = codesIn([plain(card)], null, known);
    return codes.length === 1 ? identity(...codes[0].split(' ')) : null;
  };
  const fromSites = new Set(cards.filter(({ source }) => !['manual', 'ai'].includes(source)).map(read));
  return (card) => {
    const code = read(card);
    if (!code) return null;
    const [dept, number] = code.split(' ');
    const same = (other) => {
      const [otherDept, otherNumber] = (other || '').split(' ');
      return number === otherNumber && (dept.startsWith(otherDept) || otherDept.startsWith(dept))
        && !(fromSites.has(code) && fromSites.has(other));
    };
    const key = saved.includes(code) ? code : saved.find(same)
      || (fromSites.has(code) ? code : [...fromSites, ...known.keys()].find(same)) || code;
    return { key, name: known.get(key) || key };
  };
}

module.exports = { resolveCourse, courseCodes, DISCIPLINES };
