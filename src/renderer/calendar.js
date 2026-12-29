'use strict';

// The calendar projects the board snapshot onto local due dates. Its cursor and filters never move a ticket.
(() => {
  const dates = window.calendarDates;
  const { el, icon, textButton, urgencyOf } = window.tickets;
  const range = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
  const full = new Intl.DateTimeFormat('en-CA', { dateStyle: 'full' });
  const monthYear = new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric' });
  const time = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const periods = ['week', 'month', 'year'];
  const countLabel = (n) => n === 1 ? '1 ticket' : `${n} tickets`;
  const items = (key) => grouped.get(key) || [];
  const add = (day) => window.ticketEditor.addOn(day);
  let grouped = new Map();
  let period = 'week';
  let cursor = null; // Follow today across midnight until the user browses elsewhere.
  let selected = '';
  let showDone = true;

  function drawTickets(list, cards, now) {
    list.replaceChildren(...cards.map((card) => window.tickets.card(card, handlers, now, { calendar: true })));
  }

  function drawDialog() {
    const list = $('cal-list');
    const cards = items(selected);
    drawTickets(list, cards, Date.now());
    if (!cards.length) list.append(el('p', 'empty', selected ? 'Nothing due this day' : 'No undated tickets'));
  }

  function openDay(date) {
    selected = date ? dates.key(date) : '';
    $('cal-day-title').textContent = date ? full.format(date) : 'No date';
    drawDialog();
    $('cal-dialog').showModal();
    $('cal-list').scrollTop = 0;
  }

  function emptyWeek(days) {
    const empty = period === 'week' && days.every((date) => !items(dates.key(date)).length);
    $('cal-empty').hidden = !empty;
    if (!empty) return;
    const end = dates.key(days[6]);
    const next = [...grouped.keys()].filter((day) => day > end && items(day).some((card) => card.status === 'todo')).sort()[0];
    const jump = $('cal-jump');
    jump.hidden = !next;
    if (next) {
      jump.dataset.next = next;
      jump.textContent = `Next due · ${range.format(new Date(next + 'T12:00'))}`;
    }
  }

  function dayNumber(date, today) {
    const number = el('span', 'cal-number', date.getDate());
    if (dates.key(date) === today) number.setAttribute('aria-current', 'date');
    return number;
  }

  function week(days, today, now) {
    const grid = el('div', 'cal-week');
    for (const [index, date] of days.entries()) {
      const key = dates.key(date);
      const cards = items(key);
      const day = el('section', 'cal-week-day');
      day.dataset.date = key;
      day.setAttribute('aria-label', full.format(date));
      const head = el('h3', 'cal-day-head');
      const view = textButton('', 'cal-day-name', () => openDay(date));
      view.setAttribute('aria-label', `${full.format(date)}, ${countLabel(cards.length)}`);
      view.setAttribute('aria-haspopup', 'dialog');
      view.append(el('span', '', weekdays[index]), dayNumber(date, today));
      if (cards.length) view.append(el('span', 'count', cards.length));
      const plus = textButton('', 'icon-button cal-add', () => add(key));
      plus.title = `Add a ticket for ${full.format(date)}`;
      plus.setAttribute('aria-label', plus.title);
      plus.setAttribute('aria-haspopup', 'dialog');
      plus.append(icon('plus'));
      head.append(view, plus);
      const stack = el('div', 'stack cal-stack');
      drawTickets(stack, cards, now);
      day.append(head, stack);
      grid.append(day);
    }
    return grid;
  }

  function entry(card, now) {
    const due = new Date(card.dueAt);
    const finished = card.status !== 'todo';
    const urgency = finished ? 'none finished' : urgencyOf(due.getTime(), now);
    const row = el('span', `pill due cal-entry ${urgency}`);
    const title = el('span', 'cal-name', card.title);
    const clock = el('time', '', time.format(due));
    clock.dateTime = card.dueAt;
    row.title = [card.course, card.title, clock.textContent, finished ? 'Done' : ''].filter(Boolean).join(' · ');
    row.append(title, clock);
    return row;
  }

  function setTabStop(cell) {
    if (cell.tabIndex === 0) return;
    cell.parentElement.querySelector('.cal-cell[tabindex="0"]').tabIndex = -1;
    cell.tabIndex = 0;
  }

  function month(date, today, now) {
    const grid = el('div', 'cal-month');
    for (const name of weekdays) grid.append(el('span', 'cal-weekday', name));
    const cells = dates.month(date);
    for (const day of cells) {
      const key = dates.key(day);
      const cards = items(key);
      const cell = textButton('', 'cal-cell', () => openDay(day));
      cell.dataset.date = key;
      if (day.getMonth() !== date.getMonth()) cell.classList.add('outside');
      cell.setAttribute('aria-haspopup', 'dialog');
      const labels = [full.format(day), countLabel(cards.length)];
      cell.append(dayNumber(day, today));
      for (const card of cards.slice(0, 2)) {
        const row = entry(card, now);
        labels.push(row.title);
        cell.append(row);
      }
      if (cards.length > 2) cell.append(el('span', 'cal-more', `+${cards.length - 2} more`));
      cell.setAttribute('aria-label', labels.join(', '));
      cell.tabIndex = key === dates.key(date) ? 0 : -1;
      grid.append(cell);
    }
    // One tab stop for the grid. Arrows move by a day or a week, Enter opens the day.
    grid.addEventListener('focusin', (event) => setTabStop(event.target));
    grid.addEventListener('keydown', (event) => {
      const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
      if (!delta) return;
      event.preventDefault();
      const buttons = [...grid.querySelectorAll('.cal-cell')];
      const index = buttons.indexOf(event.target) + delta;
      if (buttons[index]) {
        setTabStop(buttons[index]);
        buttons[index].focus();
      } else {
        const next = new Date(event.target.dataset.date + 'T12:00');
        next.setDate(next.getDate() + delta);
        navigate(next);
        $('cal-body').querySelector('.cal-cell[tabindex="0"]').focus();
      }
    });
    return grid;
  }

  function year(date, today) {
    const grid = el('div', 'cal-year');
    for (let i = 0; i < 12; i++) {
      const start = new Date(date.getFullYear(), i, 1, 12);
      const button = textButton('', 'cal-mini', () => {
        navigate(start, 'month');
        $('cal-body').querySelector('.cal-cell[tabindex="0"]').focus();
      });
      const head = el('span', 'cal-mini-head', start.toLocaleDateString('en-CA', { month: 'long' }));
      button.append(head);
      for (const name of weekdays) button.append(el('span', 'cal-initial', name[0]));
      let total = 0;
      for (const day of dates.month(start)) {
        if (day.getMonth() !== i) { button.append(el('span')); continue; }
        const cards = items(dates.key(day));
        const number = dayNumber(day, today);
        if (cards.length) {
          number.classList.add('has-tickets');
          number.title = `${full.format(day)} · ${countLabel(cards.length)}`;
          total += cards.length;
        }
        button.append(number);
      }
      if (total) head.append(el('span', 'count', total));
      button.setAttribute('aria-label', `${monthYear.format(start)}, ${countLabel(total)}`);
      grid.append(button);
    }
    return grid;
  }

  function render(reveal = false) {
    const now = new Date();
    const date = cursor || now;
    const today = dates.key(now);
    const cards = state.cards.filter((card) => inCourse(card) && (showDone || card.status === 'todo'));
    renderFarChip('cal-far', cards);
    grouped = dates.group(cards.filter(isShown));
    $('cal-undated-count').textContent = items('').length;
    $('cal-done').setAttribute('aria-pressed', String(showDone));
    for (const button of document.querySelectorAll('[data-period]')) {
      button.setAttribute('aria-pressed', String(button.dataset.period === period));
    }
    $('cal-prev').setAttribute('aria-label', `Previous ${period}`);
    $('cal-next').setAttribute('aria-label', `Next ${period}`);

    const body = $('cal-body');
    const focused = document.activeElement;
    const oldDay = focused.closest('[data-date]')?.dataset.date;
    const oldMonth = [...body.querySelectorAll('.cal-mini')].indexOf(focused);
    const oldCard = focused.closest('.calendar-page .ticket')?.dataset.cardId;
    const offsets = new Map([...body.querySelectorAll('.cal-stack')].map((list) => [list.parentNode.dataset.date, list.scrollTop]));
    const days = dates.week(date);
    emptyWeek(days);
    const label = period === 'week' ? range.formatRange(days[0], days[6])
      : period === 'month' ? monthYear.format(date) : String(date.getFullYear());
    const changed = label !== $('cal-range').textContent;
    if (changed) $('cal-range').textContent = label;
    const content = period === 'week' ? week(days, today, now.getTime())
      : period === 'month' ? month(date, today, now.getTime()) : year(date, today);
    body.replaceChildren(content);
    if (changed || reveal) {
      body.scrollTop = 0;
      const day = content.querySelector(`[data-date="${dates.key(date)}"]`);
      const target = period === 'year' ? content.children[date.getMonth()] : day;
      if (target) target.scrollIntoView({ inline: 'center', block: 'nearest' });
    }
    for (const list of body.querySelectorAll('.cal-stack')) list.scrollTop = offsets.get(list.parentNode.dataset.date) || 0;
    if ($('cal-dialog').open) drawDialog();

    // Restore focus on live updates only. Adjacent month grids can share dates.
    if (reveal) return;
    if (oldCard) {
      if (focused.matches('input')) focusTicketControl(oldCard, '.subtasks input', [...focused.closest('.subtasks').querySelectorAll('input')].indexOf(focused));
      else focusTicketControl(oldCard, focused.matches('.edit-ticket') ? '.edit-ticket' : '.check-button');
    } else if (oldDay) {
      const day = content.querySelector(`[data-date="${oldDay}"]`);
      const target = focused.matches('.cal-cell') ? day : day?.querySelector(focused.matches('.cal-add') ? '.cal-add' : '.cal-day-name');
      if (target?.matches('.cal-cell')) setTabStop(target);
      target?.focus({ preventScroll: true });
    } else if (oldMonth !== -1 && period === 'year') content.children[oldMonth]?.focus({ preventScroll: true });
  }

  function navigate(date, view = period) {
    cursor = date;
    period = view;
    remember('ots.calendarView', period);
    render(true);
  }

  function bind() {
    const saved = remembered('ots.calendarView', 'week');
    if (periods.includes(saved)) period = saved;
    for (const button of document.querySelectorAll('[data-period]')) {
      button.addEventListener('click', () => navigate(cursor, button.dataset.period));
    }
    $('cal-prev').addEventListener('click', () => navigate(dates.move(cursor || new Date(), period, -1)));
    $('cal-next').addEventListener('click', () => navigate(dates.move(cursor || new Date(), period, 1)));
    $('cal-today').addEventListener('click', () => navigate(null));
    $('cal-jump').addEventListener('click', () => {
      navigate(new Date($('cal-jump').dataset.next + 'T12:00'));
      $('cal-today').focus();
    });
    $('cal-done').addEventListener('click', () => { showDone = !showDone; render(); });
    $('cal-add').addEventListener('click', () => add(dates.key(cursor || new Date())));
    $('cal-undated').addEventListener('click', () => openDay(null));
    $('cal-add-day').addEventListener('click', () => add(selected));
    $('cal-close').addEventListener('click', () => $('cal-dialog').close());
    $('cal-dialog').addEventListener('close', () => {
      if ($('cal-dialog').open) return;
      $('cal-list').replaceChildren();
      if (state.page !== 'calendar') return;
      const day = $('cal-body').querySelector(`[data-date="${selected}"]`);
      if (day?.matches('.cal-cell')) setTabStop(day);
      (day?.querySelector('.cal-day-name') || day || $('cal-undated')).focus({ preventScroll: true });
    });
  }

  window.ticketCalendar = { bind, render };
})();
