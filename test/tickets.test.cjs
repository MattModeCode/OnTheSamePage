'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// tickets.js is a browser script; its pure helpers run here with a stub window.
function loadTickets(document) {
  const context = { window: {}, document };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'tickets.js'), 'utf8'), context);
  return context.window.tickets;
}

const { urgencyOf, dueLabel } = loadTickets();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 10, 18, 10, 0).getTime(); // Wed 18 Nov 2026, 10:00 local

test('the ticket subject chip displays course codes and generic subject labels', () => {
  const createElement = () => ({
    dataset: {}, children: [],
    append(...nodes) { this.children.push(...nodes); },
    setAttribute() {}, addEventListener() {},
  });
  const { card } = loadTickets({ createElement, createElementNS: createElement });
  for (const [source, course] of [['childsmath', 'MATH 1ZA3'], ['loncapa', 'Physics']]) {
    const ticket = card({ id: 'sample', source, course, title: 'Homework', status: 'todo' }, {}, NOW);
    const chip = ticket.children[0].children[0];
    assert.equal(chip.className, 'ticket-course');
    assert.equal(chip.textContent, course);
  }
});

test('urgency follows the agreed ladder at each boundary', () => {
  assert.equal(urgencyOf(NOW - 1, NOW), 'overdue');
  assert.equal(urgencyOf(NOW, NOW), 'red');
  assert.equal(urgencyOf(NOW + DAY - 1, NOW), 'red');
  assert.equal(urgencyOf(NOW + DAY, NOW), 'orange');
  assert.equal(urgencyOf(NOW + 3 * DAY - 1, NOW), 'orange');
  assert.equal(urgencyOf(NOW + 3 * DAY, NOW), 'yellow');
  assert.equal(urgencyOf(NOW + 7 * DAY, NOW), 'yellow');
  assert.equal(urgencyOf(NOW + 7 * DAY + 1, NOW), 'grey');
});

test('overdue labels count hours under a day and days after', () => {
  assert.equal(dueLabel(NOW - 10 * MINUTE, NOW), 'Overdue 1 hour');
  assert.equal(dueLabel(NOW - 5 * HOUR, NOW), 'Overdue 5 hours');
  assert.equal(dueLabel(NOW - DAY, NOW), 'Overdue 1 day');
  assert.equal(dueLabel(NOW - 3 * DAY - HOUR, NOW), 'Overdue 3 days');
});

test('near times read as minutes, today and tomorrow', () => {
  assert.equal(dueLabel(NOW + 20 * MINUTE, NOW), 'In 20 min');
  assert.match(dueLabel(NOW + 3 * HOUR, NOW), /^Today /);
  assert.match(dueLabel(NOW + DAY, NOW), /^Tomorrow /);
});

test('a weekday alone is used only inside six days', () => {
  const soon = dueLabel(NOW + 4 * DAY, NOW);
  assert.doesNotMatch(soon, /Nov/);
  const weekOut = dueLabel(NOW + 7 * DAY, NOW);
  assert.match(weekOut, /Nov 25/);
});
