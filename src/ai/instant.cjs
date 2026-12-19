'use strict';

const chrono = require('chrono-node');
const { resolveCourse } = require('../board/course.cjs');
const { cleanTicket, MAX_TICKETS } = require('./ticket.cjs');

const BULLET = /^(?:[-*•–—]|\d+[.)])\s+|^\[[ xX]\]\s*/;
const ACTION = /^(?:buy|call|email|finish|submit|send|meet|pay|pick up|book|write|read|review|study|prepare|schedule|remind me to)\b/i;
const KIND = /\b(midterm|exam|lab|quiz|assignment|homework|essay|problem set|report|project)\b/i;
const CODE = /\b([a-z]{2,12})[ _-]*(\d[a-z][a-z0-9]\d)\b/i;

// A separator within a date ("Jan 5, 2027") or a single title ("bread and milk") is not a new ticket.
function splitLine(line, now) {
  const breaks = [...line.matchAll(/(?:,\s*|\s+)(?:and then|and|then|also|plus)\s+|,(?!\s*\d)\s*|[.!?]\s+(?=[a-z])/gi)];
  if (!breaks.length) return [line];
  const dates = chrono.parse(line, now);
  const tasks = [];
  let start = 0;
  for (const [i, separator] of breaks.entries()) {
    const next = separator.index + separator[0].length;
    const end = breaks[i + 1]?.index ?? line.length;
    const left = line.slice(start, separator.index);
    const right = line.slice(next, end);
    if (!left || !right || dates.some((d) => d.index < separator.index && d.index + d.text.length > next)) continue;
    const separateDates = dates.some((d) => d.index >= start && d.index < separator.index)
      && dates.some((d) => d.index >= next && d.index < end);
    const sentence = /^[.!?]/.test(separator[0]) && !/\b(?:dr|mr|mrs|ms|prof|st)$/i.test(left);
    if (sentence || /\b(?:then|also)\b/i.test(separator[0]) || ACTION.test(right)
        || (KIND.test(left) && KIND.test(right)) || separateDates) {
      tasks.push(left);
      start = next;
    }
  }
  return [...tasks, line.slice(start)];
}

function courseOf(text, courses) {
  const code = text.match(CODE);
  const course = resolveCourse({ title: text }, { knownCourses: courses });
  if (course || code) return { course: course || (code[1] + ' ' + code[2]).toUpperCase(), label: code?.[0] };
  const word = text.match(/^[a-z]{3,}\b/i)?.[0];
  if (!word) return {};
  const subject = ({ calc: 'math', calculus: 'math', phys: 'physics' })[word.toLowerCase()] || word.toLowerCase();
  const matches = courses.filter((name) => name.toLowerCase().split(' ')[0] === subject);
  return matches.length === 1 ? { course: matches[0], label: word } : {};
}

function dueTime(match, now) {
  const { start, text } = match;
  const date = start.date();
  if (/\btonight\b/i.test(text) && /\bmidnight\b/i.test(text)) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();
  }
  if (start.isCertain('timezoneOffset')) return date.toISOString();
  // A bare weekday always means its next occurrence, just like the model instructions.
  if (start.isCertain('weekday') && !start.isCertain('day') && !/\b(?:last|this)\b/i.test(text)) {
    date.setFullYear(now.getFullYear(), now.getMonth(), now.getDate() + ((start.get('weekday') - now.getDay() + 7) % 7 || 7));
  }
  if (start.isCertain('hour') && date.getHours() !== start.get('hour')) return null;
  if (!start.isCertain('hour') && !/\b(?:morning|afternoon|evening)\b/i.test(text)) date.setHours(23, 59, 0, 0);
  return date.toISOString();
}

function readTask(words, now, courses) {
  const task = words.replace(/^(?:please\s+)?(?:remind me to|i (?:need|have) to|add (?:a )?(?:ticket|event) (?:to|for))\s+/i, '');
  const { course, label } = courseOf(task, courses);
  const body = label ? task.replace(label, ' ').trim() : task;
  // Keep offsets aligned with the original title. A session or assignment number isn't an hour.
  const searchable = body
    .replace(/\b(assignment|lab|quiz|session|chapter|exam|midterm|lecture|project|problem set|module|week|part)\s+#?(\d+)(?=\s|$)/gi,
      (full, noun, number) => full.slice(0, -number.length) + ' '.repeat(number.length))
    .replace(/\bby(?=\s+(?:\d{1,2}(?::\d\d(?:\s*[ap]m)?|\s*[ap]m)|noon|midnight)\b)/gi, 'at');
  const dates = chrono.parse(searchable, now, { forwardDate: true });
  const match = dates.length === 1 && dates[0];
  const dueAt = match && dueTime(match, now);
  let title = body;
  if (dueAt) {
    const before = body.slice(0, match.index).replace(/\b(?:due(?: on| by| at)?|by|on|at|for|from)\s*[:@]?\s*$/i, '');
    title = before + ' ' + body.slice(match.index + match.text.length).replace(/^\.$/, '');
  }
  title = title.replace(/^[\s,:–—-]+|[\s,:–—-]+$/g, '').trim() || task || words;
  if (title.length > 200) throw new Error('A ticket title is over 200 characters. Split the text into shorter lines.');
  const kind = title.match(KIND)?.[1].toLowerCase();
  return cleanTicket({ title, course, kind: kind?.replace(/^(?:homework|essay|problem set|report|project)$/, 'assignment'), dueAt: dueAt || null });
}

function instantTickets(input, now, courses) {
  const normalized = input.replace(/(\d\s*)([ap])\.m\./gi, '$1$2m');
  const tasks = normalized.split(/[\r\n;]+/).map((line) => line.trim().replace(BULLET, '').trim()).filter(Boolean).flatMap((line) => splitLine(line, now));
  if (tasks.length > MAX_TICKETS) throw new Error(`Paste at most ${MAX_TICKETS} tasks at a time.`);
  return tasks.map((task) => ({ ...readTask(task.trim(), now, courses), sourceText: task.trim() }));
}

module.exports = { instantTickets };
