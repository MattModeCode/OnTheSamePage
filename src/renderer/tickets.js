'use strict';

// Ticket drawing for the board: due pill urgency, source and progress pills, the round check button.
// Pure DOM builders; actions come in through `handlers`, so this file never talks to the main process.
(() => {
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const SOURCES = Object.freeze({
    avenue: 'Brightspace', childsmath: "Child's Math", loncapa: 'LON-CAPA', ai: 'Imported', manual: 'Manual', echo: 'Echo360',
  });
  const TIME = { hour: 'numeric', minute: '2-digit' };
  const DAY = { month: 'short', day: 'numeric' };
  const WEEKDAY = { weekday: 'short' };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  }

  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  // grey over 7 days, yellow 3 to 7, orange 1 to 3, red under 24 hours, overdue its own state.
  function urgencyOf(dueMs, nowMs) {
    const left = dueMs - nowMs;
    if (left < 0) return 'overdue';
    if (left < DAY_MS) return 'red';
    if (left < 3 * DAY_MS) return 'orange';
    if (left <= 7 * DAY_MS) return 'yellow';
    return 'grey';
  }

  // Words carry the urgency too, so colour is never the only signal.
  function dueLabel(dueMs, nowMs) {
    const due = new Date(dueMs);
    const now = new Date(nowMs);
    const left = dueMs - nowMs;
    if (left < 0) {
      const late = nowMs - dueMs;
      return late < DAY_MS ? `Overdue ${plural(Math.max(1, Math.floor(late / HOUR_MS)), 'hour')}` : `Overdue ${plural(Math.floor(late / DAY_MS), 'day')}`;
    }
    const time = due.toLocaleTimeString([], TIME);
    if (sameDay(due, now)) return left < HOUR_MS ? `In ${Math.max(1, Math.round(left / 60000))} min` : `Today ${time}`;
    if (sameDay(due, new Date(nowMs + DAY_MS))) return `Tomorrow ${time}`;
    // A weekday alone is clear only inside the coming six days; a week out it would name today.
    return left < 6 * DAY_MS ? `${due.toLocaleDateString([], WEEKDAY)} ${time}` : `${due.toLocaleDateString([], DAY)}, ${time}`;
  }

  function pill(className, text, dotClass) {
    const node = el('span', `pill ${className}`);
    if (dotClass) node.append(el('span', `pill-dot ${dotClass}`));
    node.append(el('span', '', text));
    return node;
  }

  function roundButton(name, label, onClick) {
    const node = el('button', `check-button${name === 'undo' ? ' undo' : ''}`);
    node.type = 'button';
    node.setAttribute('aria-label', label);
    node.title = label;
    node.append(icon(name));
    node.addEventListener('click', onClick);
    return node;
  }

  function checklist(item, handlers) {
    const list = named(el('div', 'subtasks'), `Subtasks for ${item.title}`);
    list.setAttribute('role', 'group');
    item.subtasks.forEach((task, index) => {
      const label = el('label');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.checked = task.done;
      checkbox.addEventListener('change', () => handlers.toggleSubtask(item, index, checkbox));
      label.append(checkbox, el('span', '', task.title));
      list.append(label);
    });
    return list;
  }

  function card(item, handlers, nowMs = Date.now(), { calendar = false } = {}) {
    const dueMs = item.dueAt ? Date.parse(item.dueAt) : NaN;
    const open = item.status === 'todo';
    const urgency = open && Number.isFinite(dueMs) ? urgencyOf(dueMs, nowMs) : 'none';
    const node = el('article', `ticket urgency-${urgency}${open ? '' : ' finished'}`);
    node.dataset.cardId = item.id;
    const body = el('div', 'ticket-body');
    body.append(el('span', 'ticket-course', item.course || 'No course'), el('h3', 'ticket-title', item.title));
    const pills = el('div', 'pills');
    if (Number.isFinite(dueMs)) {
      const date = new Date(dueMs);
      const label = open ? dueLabel(dueMs, nowMs) : date.toLocaleDateString([], DAY);
      // A calendar day already names the date. Show the exact time even for overdue and finished work.
      const time = (urgency === 'overdue' ? 'Overdue · ' : '') + date.toLocaleTimeString([], TIME);
      const due = pill(`due ${urgency}`, calendar ? time : label, 'urgency');
      if (calendar) due.title = label;
      pills.append(due);
    } else if (open) pills.append(pill('due none', 'No date', 'urgency'));
    pills.append(pill('source', SOURCES[item.source] || 'Manual', `source-${SOURCES[item.source] && item.source !== 'ai' ? item.source : 'manual'}`));
    if (item.source === 'avenue' && item.submittedAt) pills.append(pill('progress', 'Submitted on Brightspace'));
    if (item.progressTotal > 0 && item.progressDone != null) {
      const source = item.source === 'childsmath' ? 'Child’s Math' : 'LON-CAPA';
      pills.append(pill('progress', item.progressDone >= item.progressTotal
        ? `Complete on ${source}` : `${item.progressDone} of ${item.progressTotal} complete`));
    }
    body.append(pills);
    if (item.subtasks?.length) {
      const done = item.subtasks.filter((task) => task.done).length;
      pills.append(pill('progress', `${done}/${plural(item.subtasks.length, 'subtask')}`));
      body.append(checklist(item, handlers));
    }
    const actions = el('div', 'ticket-tools');
    if (open) actions.append(roundButton('check', `Mark ${item.title} done`, (event) => handlers.done(item.id, event.currentTarget)));
    else if (item.status === 'done') actions.append(roundButton('undo', `Move ${item.title} back to the board`, (event) => handlers.reopen(item.id, event.currentTarget)));
    const edit = named(textButton('', 'icon-button edit-ticket', () => handlers.edit(item)), `Edit ${item.title}`);
    edit.title = 'Edit ticket';
    edit.append(icon('pencil'));
    actions.append(edit);
    node.append(body, actions);
    return node;
  }

  function textButton(label, className, onClick) {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function named(node, label) {
    node.setAttribute('aria-label', label);
    return node;
  }

  // Show the notice text and keep legacy summaries readable.
  function notice(item, handlers) {
    const node = el('article', `ticket notice${item.status === 'unread' ? ' unread' : ''}${item.priority === 'low' ? ' low-priority' : ''}`);
    const body = el('div', 'ticket-body');
    const provider = item.provider || 'Brightspace';
    body.append(el('span', 'ticket-course', item.course || provider));
    // Every notice with a link opens its whole announcement on Brightspace, however long it is.
    if (item.url) {
      const title = textButton(item.title, 'ticket-title title-link', (event) => handlers.open(item.id, event.currentTarget));
      title.setAttribute('aria-label', `Open ${item.title} on ${provider}`);
      body.append(el('h3', 'ticket-heading', ''));
      body.lastChild.append(title);
    } else {
      body.append(el('h3', 'ticket-title', item.title));
    }
    if (item.summary) body.append(el('p', 'ticket-summary', item.summary));
    const actions = el('div', 'ticket-actions');
    if (item.status === 'unread') actions.append(named(textButton('Mark read', 'chip-button small', (event) => handlers.read(item.id, event.currentTarget)), `Mark ${item.title} read`));
    if (item.url) {
      const read = textButton(`Open on ${provider}`, 'text-button with-icon', (event) => handlers.open(item.id, event.currentTarget));
      read.setAttribute('aria-label', `Open ${item.title} on ${provider}`);
      read.append(icon('link'));
      actions.append(read);
    }
    actions.append(named(textButton('Dismiss', 'text-button', (event) => handlers.dismiss(item.id, event.currentTarget)), `Dismiss ${item.title}`));
    body.append(actions);
    node.append(body);
    return node;
  }

  window.tickets = Object.freeze({ card, notice, icon, el, textButton, urgencyOf, dueLabel });
})();
