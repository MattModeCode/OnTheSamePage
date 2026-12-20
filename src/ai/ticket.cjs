'use strict';

// The ticket rules shared by the MCP server and the Paste tasks box.

const MAX_TICKETS = 50;
const MAX_SUBTASKS = 50;
const MAX_TITLE = 200;
const MAX_COURSE = 60;
const LATEST_DUE_YEAR = 2100;
const KINDS = Object.freeze(['assignment', 'midterm', 'exam', 'lab', 'quiz', 'other']);

const DUE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const squash = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

function cleanSubtasks(items = []) {
  if (!Array.isArray(items) || items.length > MAX_SUBTASKS) throw new Error(`Give a list of at most ${MAX_SUBTASKS} subtasks.`);
  return items.map((item) => {
    const title = squash(item?.title);
    if (!title || title.length > MAX_TITLE) throw new Error(`Each subtask needs a title of 1 to ${MAX_TITLE} characters.`);
    if (item.done !== undefined && typeof item.done !== 'boolean') throw new Error('Subtask completion must be true or false.');
    return { title, done: item.done ?? false };
  });
}

// A bare date means the end of that day here. Date.parse would read it as UTC midnight, the evening before.
function localDue(value) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new Error('A date must be text.');
  const text = squash(value);
  if (!text) return null;
  const match = DUE_TIME.exec(text);
  if (match) {
    const [, y, m, d, h = '23', min = '59', s = '00', fraction = '', zone] = match;
    const [year, month, day, hour, minute, second] = [y, m, d, h, min, s].map(Number);
    const date = new Date(0);
    const milliseconds = Number(fraction.slice(1, 4).padEnd(3, '0'));
    // Check the wall clock before applying a zone offset. Date.parse can roll over invalid dates.
    if (zone) {
      date.setUTCFullYear(year, month - 1, day);
      date.setUTCHours(hour, minute, second, milliseconds);
    } else {
      date.setFullYear(year, month - 1, day);
      date.setHours(hour, minute, second, milliseconds);
    }
    const actual = zone
      ? [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
      : [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()];
    if ([year, month - 1, day, hour, minute, second].every((part, index) => part === actual[index])) {
      const due = zone ? new Date(`${y}-${m}-${d}T${h}:${min}:${s}${fraction}${zone}`) : date;
      if (due.getUTCFullYear() <= LATEST_DUE_YEAR) return due.toISOString();
    }
  }
  throw new Error(`"${text.slice(0, 40)}" is not a date. Use YYYY-MM-DD or YYYY-MM-DDTHH:MM.`);
}

// `lenientDate` keeps a task whose date a model got wrong, as an undated ticket.
function cleanTicket(input, { lenientDate = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A ticket must be an object.');
  const title = squash(input.title).slice(0, MAX_TITLE);
  if (!title) throw new Error('A ticket needs a title.');
  if (input.course != null && typeof input.course !== 'string') throw new Error('A course must be text.');
  if (input.kind != null && typeof input.kind !== 'string') throw new Error('A ticket kind must be text.');
  let dueAt = null;
  try { dueAt = localDue(input.dueAt); } catch (error) { if (!lenientDate) throw error; }
  const ticket = { title, course: squash(input.course).slice(0, MAX_COURSE), kind: KINDS.includes(input.kind) ? input.kind : 'other', dueAt };
  if (input.subtasks !== undefined) ticket.subtasks = cleanSubtasks(input.subtasks);
  return ticket;
}

// Sending the same list twice must not double the board. A finished undated task may be added again.
function sameTicket(card, ticket) {
  if (card.status === 'archived' || (card.status === 'done' && !card.dueAt)) return false;
  return card.title.toLowerCase() === ticket.title.toLowerCase()
    && (card.course || '').toLowerCase() === ticket.course.toLowerCase()
    && (card.dueAt || null) === ticket.dueAt;
}

// Adds each ticket through `create`, one result per ticket, so one failure does not hide the rest.
async function addTickets(tickets, create) {
  const results = [];
  for (const ticket of tickets) {
    try {
      const card = await create(ticket);
      results.push(card ? { ticket, outcome: card.importUpdated ? 'updated' : 'added', card } : { ticket, outcome: 'skipped' });
    } catch (error) { results.push({ ticket, outcome: 'failed', error: error.message }); }
  }
  return results;
}

module.exports = { MAX_TICKETS, MAX_SUBTASKS, KINDS, LATEST_DUE_YEAR, localDue, cleanSubtasks, cleanTicket, sameTicket, addTickets };
