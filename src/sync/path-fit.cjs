'use strict';

// Keeps a file's full path short enough for Windows, which refuses paths near 260 characters.
// Only win32 is touched. Names are shortened to a stable prefix plus "~" and a hash of the original,
// so two long names that begin alike stay different, and a name always shortens the same way.

const crypto = require('node:crypto');

const MAX_FULL_PATH = 250;
// Room for the ".part" a download is written under, and a " (99)" for a changed revision.
const SUFFIX_RESERVE = 10;
const MIN_STEM = 12;
const FOLDER_LADDER = Object.freeze([40, 20]);
const MAX_EXTENSION = 12;
const HASH_CHARS = 6;

const trimRoot = (root) => String(root).replace(/[\\/]+$/, '');
const totalLength = (root, parts) => trimRoot(root).length + parts.reduce((sum, part) => sum + 1 + part.length, 0);

// Cut at `length` characters in all, without splitting a surrogate pair.
function shortenName(name, length) {
  if (name.length <= length) return name;
  const tag = `~${crypto.createHash('sha1').update(name).digest('hex').slice(0, HASH_CHARS)}`;
  const head = name.slice(0, length - tag.length).replace(/[\uD800-\uDBFF]$/, '').replace(/[. ]+$/, '');
  return `${head}${tag}`;
}

function splitName(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || name.length - dot > MAX_EXTENSION) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function shortenFile(name, excess) {
  const { stem, ext } = splitName(name);
  const keep = Math.max(MIN_STEM, stem.length - excess);
  return `${shortenName(stem, keep)}${ext}`;
}

// `parts` are the folders and file name below `root`. Returns them unchanged when they fit,
// or when the platform is not Windows; throws when nothing short of a shorter root would help.
function fitRelative(root, parts, { platform = process.platform, limit = MAX_FULL_PATH - SUFFIX_RESERVE } = {}) {
  if (platform !== 'win32') return parts;
  let fitted = [...parts];
  const excess = () => totalLength(root, fitted) - limit;
  if (excess() <= 0) return fitted;
  fitted[fitted.length - 1] = shortenFile(fitted[fitted.length - 1], excess());
  for (const width of FOLDER_LADDER) {
    if (excess() <= 0) return fitted;
    fitted = fitted.map((part, index) => (index < fitted.length - 1 ? shortenName(part, width) : part));
  }
  if (excess() > 0) throw new Error('The course folder path is too long for Windows. Choose a shorter course folder in Settings.');
  return fitted;
}

module.exports = { fitRelative, shortenName, MAX_FULL_PATH, SUFFIX_RESERVE };
