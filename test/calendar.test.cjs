'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCalendar, similar } = require('../src/calendar.cjs');
const { applyCardToCalendar, reconcileCalendar, calendarFor, MAX_CREATES_PER_PASS } = require('../src/board/calendar-sync.cjs');
const { ingestAvenue, ingestChildsMath, courseForChildsMath } = require('../src/board/ingest.cjs');
const { openBoard } = require('../src/board/store.cjs');

const NOW = new Date('2026-10-28T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days, hours = 0) => new Date(NOW.getTime() + days * DAY + hours * 3600 * 1000).toISOString();
const config = {
  childsMath: { course: 'MATH 1ZA3' },
  courses: [
    { code: 'MATH 1ZC3', folder: 'MATH 1ZC3', calendar: 'MATH 1ZC3' },
    { code: 'MATH 1ZA3', folder: 'MATH 1ZA3', calendar: 'MATH 1ZA3' },
    { code: 'ENGINEER 1P13', folder: 'ENGINEER 1P13', calendar: 'ENGINEER 1P13A' },
    { code: '', folder: 'The Engineering Career', calendar: 'The Engineering Career' },
  ],
};

// A calendar that behaves like the helper: remembers events, returns what `list` asks for.
function fakeHelper(events = []) {
  const state = { events: [...events], calls: [] };
  const run = async (request) => {
    state.calls.push(request);
    if (request.cmd === 'list') return { events: state.events.filter((event) => event.calendar === request.calendar) };
    if (request.cmd === 'upsert') {
      const existing = state.events.find((event) => event.id === request.eventId);
      const id = existing?.id || `evt-${state.events.length + 1}`;
      const next = { id, calendar: request.calendar, title: request.title, start: request.start, end: request.end };
      state.events = [...state.events.filter((event) => event.id !== id), next];
      return { eventId: id };
    }
    if (request.cmd === 'remove') { state.events = state.events.filter((event) => event.id !== request.eventId); return { removed: true }; }
    return {};
  };
  return { state, calendar: createCalendar({ run, platform: 'darwin' }) };
}

function board() { return openBoard(':memory:', { now: () => NOW }); }
const newCard = (b, overrides = {}) => b.upsertFromSource({ source: 'x', sourceKey: `k${Math.random()}`, course: 'MATH 1ZC3', title: 'Assignment 5', kind: 'assignment', dueAt: at(3), ...overrides }).card;

test('titles match on words and numbers, not on loose resemblance', () => {
  assert.ok(similar('Assignment 5', 'assignment 5 due'));
  assert.ok(similar('Midterm 1 (Chapters 1-4)', 'Midterm 1'));
  assert.ok(similar('Assign. #3', 'Assignment #3'), 'an abbreviation is the same word');
  assert.ok(!similar('Assign. #3', 'Assignment #4'));
  assert.ok(!similar('Assignment 5', 'Assignment 4'));
  assert.ok(!similar('Assignment 5', 'Lab report'));
  assert.ok(!similar('', 'Assignment 5'));
});

test('a new card creates a thirty minute event starting at the due time', async () => {
  const b = board();
  const { calendar, state } = fakeHelper();
  const card = newCard(b);
  assert.equal(await applyCardToCalendar({ card, board: b, calendar, config }), 'created');
  const event = state.events[0];
  assert.equal(event.calendar, 'MATH 1ZC3');
  assert.equal(event.start, card.dueAt);
  assert.equal(Date.parse(event.end) - Date.parse(event.start), 30 * 60 * 1000);
  assert.equal(b.get(card.id).calendarEventId, event.id);
});

test('an event someone already entered is adopted, not duplicated', async () => {
  const b = board();
  const card = newCard(b, { title: 'Assignment 5', dueAt: at(3) });
  const { calendar, state } = fakeHelper([{ id: 'mine', calendar: 'MATH 1ZC3', title: 'assignment 5 due', start: at(3), end: at(3, 1) }]);
  assert.equal(await applyCardToCalendar({ card, board: b, calendar, config }), 'adopted');
  assert.equal(state.events.length, 1);
  assert.equal(b.get(card.id).calendarEventId, 'mine');
  assert.ok(!state.calls.some((call) => call.cmd === 'upsert'), 'the existing event is left untouched');
});

test('a similar personal event ending at the deadline is left alone', async () => {
  const b = board();
  const card = newCard(b);
  const personal = { id: 'personal', title: card.title, calendar: card.course, start: at(3, -0.5), end: at(3), managed: false };
  const { calendar, state } = fakeHelper([personal]);
  assert.equal(await applyCardToCalendar({ card, board: b, calendar, config }), 'created');
  assert.deepEqual(state.events[0], personal);
  assert.equal(state.events[1].start, card.dueAt);
  assert.notEqual(b.get(card.id).calendarEventId, personal.id);
  b.close();
});

test('first adoption corrects an app-managed legacy event in place', async () => {
  const b = board();
  const card = newCard(b);
  const { calendar, state } = fakeHelper([{
    id: 'legacy', calendar: card.course, title: card.title, managed: true, start: at(3, -0.5), end: card.dueAt,
  }]);
  await applyCardToCalendar({ card, board: b, calendar, config });
  assert.equal(b.get(card.id).calendarEventId, 'legacy');
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].id, 'legacy');
  assert.equal(state.events[0].start, card.dueAt);
  assert.equal(state.events[0].end, at(3, 0.5));
});

test('a different assignment on the same day is not mistaken for a match', async () => {
  const b = board();
  const card = newCard(b);
  const { calendar, state } = fakeHelper([{ id: 'other', calendar: 'MATH 1ZC3', title: 'Assignment 4', start: at(3, -1), end: at(3) }]);
  assert.equal(await applyCardToCalendar({ card, board: b, calendar, config }), 'created');
  assert.equal(state.events.length, 2);
});

test('a changed due date moves the event instead of adding one', async () => {
  const b = board();
  const { calendar, state } = fakeHelper();
  const card = newCard(b, { sourceKey: 'stable' });
  await applyCardToCalendar({ card, board: b, calendar, config });
  const moved = b.upsertFromSource({ source: 'x', sourceKey: 'stable', course: 'MATH 1ZC3', title: 'Assignment 5', kind: 'assignment', dueAt: at(6) }).card;
  assert.equal(await applyCardToCalendar({ card: moved, board: b, calendar, config }), 'moved');
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].start, moved.dueAt);
  assert.equal(state.events[0].end, at(6, 0.5));
});

test('a finished card keeps its event, and an undated or unconfigured card makes none', async () => {
  const b = board();
  const { calendar, state } = fakeHelper();
  const card = newCard(b);
  await applyCardToCalendar({ card, board: b, calendar, config });
  assert.equal(await applyCardToCalendar({ card: b.markDone(card.id), board: b, calendar, config }), 'kept');
  assert.equal(state.events.length, 1);
  assert.equal(await applyCardToCalendar({ card: b.create({ title: 'Read' }), board: b, calendar, config }), 'skipped');
  const logs = [];
  assert.equal(await applyCardToCalendar({ card: newCard(b, { course: 'ART 1AA1' }), board: b, calendar, config, log: (m) => logs.push(m) }), 'no-calendar');
  assert.match(logs[0], /no calendar is configured/);
});

test('calendar names come from the course config, including the renamed 1P13A calendar', () => {
  assert.equal(calendarFor('ENGINEER 1P13', config), 'ENGINEER 1P13A');
  assert.equal(calendarFor('engineer 1p13', config), 'ENGINEER 1P13A');
  assert.equal(calendarFor('The Engineering Career', config), 'The Engineering Career');
  assert.equal(calendarFor('', config), null);
});

test('a calendar failure stops the pass with one message and keeps the cards', async () => {
  const b = board();
  newCard(b); newCard(b, { title: 'Quiz 2' });
  const logs = [];
  const calendar = createCalendar({ platform: 'darwin', run: async () => { throw new Error('Calendar access is denied.'); } });
  const result = await reconcileCalendar({ board: b, calendar, config, log: (m) => logs.push(m) });
  assert.equal(result.stopped, 'Calendar access is denied.');
  assert.equal(logs.length, 1);
  assert.equal(b.list().length, 2);
});

test('Brightspace deadlines become cards and old history is left out', () => {
  const b = board();
  const deadlines = [
    { orgUnitId: '1', id: 'dropbox-9', title: 'Graphics Lab 2', dueAt: at(2), course: 'ENGINEER 1P13' },
    { orgUnitId: '1', id: 'dropbox-1', title: 'Lab 0', dueAt: at(-30), course: 'ENGINEER 1P13' },
  ];
  const changes = ingestAvenue(b, deadlines, NOW);
  assert.equal(changes.length, 1);
  assert.equal(b.list()[0].kind, 'lab');
  assert.equal(ingestAvenue(b, deadlines, NOW).length, 0, 'a second pass changes nothing');
  assert.equal(ingestAvenue(b, [{ ...deadlines[0], dueAt: at(5) }], NOW)[0].change, 'moved');
});

test('Child\'s Math items take the course named in their text, else the configured one', () => {
  const b = board();
  const items = [
    { title: 'Assignment 5', page: 'Assignments', kind: 'assignment', dueAt: at(4), source: 'u' },
    { title: 'MATH 1ZC3 Midterm', page: 'Tests', kind: 'midterm', dueAt: at(9), source: 'u' },
  ];
  ingestChildsMath(b, items, config, NOW);
  assert.deepEqual(b.list().map((card) => card.course), ['MATH 1ZA3', 'MATH 1ZC3']);
  assert.equal(courseForChildsMath(items[0], { courses: config.courses }), 'Math', 'two known math courses are ambiguous');
});

test('a pass leaves cards that already have an event alone unless they changed', async () => {
  const b = board();
  const { calendar, state } = fakeHelper();
  const first = newCard(b);
  const second = newCard(b, { title: 'Quiz 2' });
  await reconcileCalendar({ board: b, calendar, config });
  const writes = () => state.calls.filter((call) => call.cmd === 'upsert').length;
  assert.equal(writes(), 2);
  await reconcileCalendar({ board: b, calendar, config });
  assert.equal(writes(), 2, 'a second pass writes nothing');
  await reconcileCalendar({ board: b, calendar, config, changedIds: new Set([first.id]) });
  assert.equal(writes(), 3);
  assert.equal(b.get(second.id).calendarEventId, 'evt-2');
});

test('a Child\'s Math course link such as "Math 1A03/1ZA3 F26" resolves to the course by its last word', () => {
  const config = { courses: [{ code: 'MATH 1ZC3' }, { code: 'MATH 1ZA3' }], childsMath: { course: '' } };
  assert.equal(courseForChildsMath({ page: 'Math 1A03/1ZA3 F26 - Admin', title: 'Assignment 4' }, config), 'MATH 1ZA3');
  assert.equal(courseForChildsMath({ page: 'Math 1ZC3 F26 - Admin', title: 'Assignment 4' }, config), 'MATH 1ZC3');
});

test('off the Mac the calendar is unavailable and every call does nothing', async () => {
  const calls = [];
  const calendar = createCalendar({ platform: 'win32', run: async (request) => { calls.push(request); return {}; } });
  assert.equal(await calendar.status(), 'unavailable');
  assert.equal(await calendar.requestAccess(), false);
  assert.equal(await calendar.ensureCalendar('PHYSICS'), null);
  assert.equal(await calendar.findMatch('PHYSICS', 'Lab 1', '2026-11-20T15:00:00Z'), null);
  assert.equal(await calendar.upsert({ calendar: 'PHYSICS', title: 'Lab 1', dueAt: '2026-11-20T15:00:00Z' }), null);
  assert.equal(await calendar.remove('abc'), false);
  assert.deepEqual(calls, []);
});

test('a pass creates at most 50 events and the next pass carries on', async () => {
  const b = board();
  const total = MAX_CREATES_PER_PASS + 20;
  for (let i = 0; i < total; i += 1) newCard(b, { title: `Quiz ${i}` });
  const { state, calendar } = fakeHelper();
  const logs = [];
  const first = await reconcileCalendar({ board: b, calendar, config, log: (m) => logs.push(m) });
  assert.equal(first.created, MAX_CREATES_PER_PASS);
  assert.equal(first.deferred, 20);
  assert.equal(state.events.length, MAX_CREATES_PER_PASS);
  assert.equal(logs.length, 1);
  const second = await reconcileCalendar({ board: b, calendar, config, log: (m) => logs.push(m) });
  assert.equal(second.created, 20);
  assert.equal(second.deferred, 0);
  assert.equal(state.events.length, total);
  assert.equal(logs.length, 1);
});

test('moves are not capped when creations are', async () => {
  const b = board();
  const total = MAX_CREATES_PER_PASS + 5;
  const cards = Array.from({ length: total }, (_, i) => newCard(b, { title: `Lab ${i}` }));
  const { calendar } = fakeHelper();
  await reconcileCalendar({ board: b, calendar, config });
  await reconcileCalendar({ board: b, calendar, config });
  const result = await reconcileCalendar({ board: b, calendar, config, changedIds: new Set(cards.map((card) => card.id)) });
  assert.equal(result.moved, total);
  assert.equal(result.deferred, 0);
});

test('a dated task without a course reaches the explicitly selected calendar', async () => {
  const b = board();
  const { calendar, state } = fakeHelper();
  b.createImported({ title: 'Dentist', dueAt: at(2) });
  await reconcileCalendar({ board: b, calendar, config: { ...config, calendarDestination: 'OnTheSamePage' } });
  assert.equal(state.events[0].calendar, 'OnTheSamePage');
  b.close();
});
