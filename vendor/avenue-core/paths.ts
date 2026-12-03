/**
 * Filesystem path construction for downloaded material.
 *
 * chrome.downloads can only write inside the browser's Downloads directory and
 * rejects any filename that is absolute, contains "..", or starts with "/".
 * Every path this module produces is relative and confined by construction.
 */

const MAX_SEGMENT_BYTES = 200;
const ILLEGAL = /[/\\:*?"<>|\u0000-\u001F\u007F]/g;
const TRAILING_JUNK = /[. ]+$/;

const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

const SUPERSCRIPTS: Record<string, string> = { '\u00b9': '1', '\u00b2': '2', '\u00b3': '3' };

/**
 * Windows reserves a device name for everything before the FIRST dot, so
 * "con.tar.gz" and "NUL.pdf" are as unusable as "con". Trailing spaces and
 * the superscript digits are ignored by Windows too.
 */
function isReservedName(name: string): boolean {
  const dot = name.indexOf('.');
  const head = dot === -1 ? name : name.slice(0, dot);
  return RESERVED.has(head.trimEnd().toLowerCase().replace(/[\u00b9\u00b2\u00b3]/g, (c) => SUPERSCRIPTS[c] ?? c));
}

const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).length;
}

/** Truncate to a byte budget without splitting a surrogate pair. */
function truncateBytes(value: string, budget: number): string {
  if (byteLength(value) <= budget) return value;
  let out = '';
  let used = 0;
  for (const char of value) {
    const size = byteLength(char);
    if (used + size > budget) break;
    out += char;
    used += size;
  }
  return out;
}

/** Split a filename into stem and extension, where the extension is short and real. */
export function splitExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return { stem: name, ext: '' };
  const ext = name.slice(dot);
  if (ext.length > 12 || /[^A-Za-z0-9.]/.test(ext)) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext };
}

/**
 * Make one path segment safe. Never returns an empty string, "." or "..".
 */
export function sanitizeSegment(raw: string): string {
  let value = (raw ?? '').normalize('NFC').replace(ILLEGAL, '-');
  value = value.replace(/\s+/g, ' ').trim();
  value = value.replace(/^\.+/, '');
  value = value.replace(TRAILING_JUNK, '');

  // A name made only of replacement dashes carries no information; do not keep it.
  if (value === '' || /^[-\s]+$/.test(value)) return 'untitled';

  const { stem, ext } = splitExtension(value);
  const extBytes = byteLength(ext);
  const stemBudget = Math.max(1, MAX_SEGMENT_BYTES - extBytes);
  let safeStem = truncateBytes(stem, stemBudget).replace(TRAILING_JUNK, '');
  if (safeStem === '' || /^[-\s]+$/.test(safeStem)) safeStem = 'untitled';

  if (isReservedName(safeStem)) safeStem = `_${safeStem}`;

  return `${safeStem}${ext}`;
}

/** Join sanitized segments into a relative path chrome.downloads will accept. */
/**
 * Each element is ONE segment, and a separator inside one is sanitised rather
 * than obeyed.
 *
 * This used to split on / and \ first, so a title containing a slash quietly
 * became a directory: the MATH 1A03 announcement "Welcome to Math 1A03/1ZA3
 * Fall 2026!" produced a folder called "Welcome to Math 1A03". Nothing escaped
 * the download root, which is why the confinement property test never saw it,
 * but a title is not a path and must not be able to make one.
 *
 * A caller that genuinely means several segments passes several elements.
 */
/**
 * The configured download subfolder is the one place a separator is meant: a
 * user may reasonably type "Avenue/Courses". Split it here, deliberately,
 * rather than splitting every segment everywhere.
 */
export function splitSubpath(subpath: string): string[] {
  return subpath.split(/[/\\]+/).filter((part) => part !== '');
}

/**
 * Split a built path into the folders to walk and the file to write.
 *
 * `chrome.downloads` takes the whole relative path in one string; the File
 * System Access API takes one segment at a time, creating each folder as it
 * goes. That is the only difference between the two writers, so it lives here
 * with the rest of the path arithmetic rather than inside either of them.
 */
export function splitRelativePath(path: string): { folders: string[]; name: string } {
  const parts = path.split('/').filter((part) => part !== '');
  return { folders: parts.slice(0, -1), name: parts[parts.length - 1] ?? '' };
}

export function buildPath(segments: readonly string[]): string {
  const safe = segments
    .map((segment) => sanitizeSegment(segment))
    .filter((segment) => segment !== '');
  if (safe.length === 0) throw new Error('buildPath requires at least one segment');
  return safe.join('/');
}

/**
 * Give a path a unique name inside its own folder.
 * `taken` is the set of paths already claimed in this run; it is not mutated.
 */
export function uniquePath(path: string, taken: ReadonlySet<string>): string {
  if (!taken.has(path)) return path;

  const slash = path.lastIndexOf('/');
  const dir = slash === -1 ? '' : path.slice(0, slash + 1);
  const name = slash === -1 ? path : path.slice(slash + 1);
  const { stem, ext } = splitExtension(name);

  for (let n = 2; n < 10_000; n += 1) {
    const candidate = `${dir}${sanitizeSegment(`${stem} (${n})${ext}`)}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error(`could not find a unique name for ${path}`);
}

/** Reject anything that would escape the download root. */
export function isConfined(path: string): boolean {
  if (path === '') return false;
  if (path.startsWith('/') || path.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  return !path.split('/').some((segment) => segment === '..' || segment === '.' || segment === '');
}

/**
 * Extensions `chrome.downloads.download` rejects as dangerous.
 *
 * The rejection is thrown from the API call, so a topic whose real filename
 * ends in one of these can never be fetched — retrying cannot help, and the
 * only visible symptom is a file that is simply not there. PHYSICS 1D03 had
 * exactly one, a `.url` shortcut uploaded as course content, and it took an
 * independent per-course count to notice.
 *
 * These are shortcut and script types rather than documents, so appending
 * `.txt` keeps the bytes and costs nothing: the content is a few lines of
 * plain text in every case.
 */
export const REFUSED_EXTENSIONS: readonly string[] = Object.freeze([
  '.url',
  '.lnk',
  '.scf',
  '.desktop',
  '.webloc',
]);

/** Make a filename one `chrome.downloads` will accept, or leave it untouched. */
export function safeDownloadName(name: string): string {
  const lower = name.toLowerCase();
  for (const ext of REFUSED_EXTENSIONS) {
    if (lower.endsWith(ext)) return `${name}.txt`;
  }
  return name;
}
