'use strict';

// Fill it in, a saved ticket and a Describe it preview share one draft. Nothing changes until Save.
(() => {
  const dialog = $('ticket-dialog');
  const form = $('add-card');
  const submit = $('add-submit');
  const list = $('subtask-list');
  const add = $('add-subtask');
  const due = $('add-due');
  let original;
  let savePreview;
  let originDay;

  function localTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function numberRows() {
    add.disabled = list.children.length >= 50;
    [...list.children].forEach((row, index) => {
      const [check, title, remove] = row.children;
      check.setAttribute('aria-label', `Subtask ${index + 1} done`);
      title.setAttribute('aria-label', `Subtask ${index + 1}`);
      remove.setAttribute('aria-label', `Remove subtask ${index + 1}`);
    });
  }

  function appendRow(task = {}) {
    const row = el('div', 'subtask-row');
    const check = el('input');
    check.type = 'checkbox';
    check.checked = Boolean(task.done);
    const title = el('input');
    title.value = task.title || '';
    title.placeholder = 'Subtask title';
    title.maxLength = 200;
    title.required = Boolean(task.title);
    title.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      if (title.value.trim() && !add.disabled) add.click();
      else submit.focus();
    });
    const remove = textButton('', 'icon-button', () => {
      const neighbour = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      numberRows();
      (neighbour?.children[1] || add).focus();
    });
    remove.append(icon('close'));
    row.append(check, title, remove);
    list.append(row);
    return title;
  }

  function open(ticket = null, onPreview = null, day = '') {
    original = ticket;
    savePreview = onPreview;
    originDay = document.activeElement.matches('.cal-add') ? day : '';
    $('ticket-heading').textContent = ticket ? 'Edit ticket' : 'Add ticket';
    submit.textContent = ticket ? 'Save changes' : 'Add ticket';
    $('add-title').value = ticket?.title || '';
    $('add-course').value = ticket?.course ?? state.course;
    $('add-kind').value = ticket?.kind || 'assignment';
    due.value = day ? `${day}T23:59` : localTime(ticket?.dueAt);
    list.replaceChildren();
    ticket?.subtasks?.forEach(appendRow);
    numberRows();
    $('ticket-error').textContent = '';
    form.hidden = false;
    dialog.showModal();
    $('add-title').focus();
  }

  function close() {
    dialog.close();
    form.hidden = true;
    if (originDay && state.page === 'calendar') {
      const plus = $('cal-body').querySelector(`[data-date="${originDay}"] .cal-add`);
      (plus || $('cal-add')).focus();
    }
    original = savePreview = null;
  }

  function readFields() {
    const title = $('add-title').value.trim();
    if (!title) { $('add-title').focus(); throw new Error('Enter a ticket title.'); }
    const subtasks = [...list.children].flatMap((row) => {
      const [check, input] = row.children;
      if (!input.value.trim() && !input.required && !check.checked) return [];
      if (!input.value.trim()) { input.focus(); throw new Error('Enter a subtask title or remove the row.'); }
      return { title: input.value.trim(), done: check.checked };
    });
    // Keep seconds and the original offset when editing something other than the deadline.
    const dueAt = due.value === localTime(original?.dueAt) ? original?.dueAt ?? null
      : due.value ? new Date(due.value).toISOString() : null;
    if (localTime(dueAt) !== due.value) { due.focus(); throw new Error('Choose a valid local time.'); }
    return { title, course: $('add-course').value.trim(), kind: $('add-kind').value, dueAt, subtasks };
  }

  async function save(event) {
    event.preventDefault();
    if (submit.disabled) return;
    try {
      const fields = readFields();
      const id = original?.id;
      submit.disabled = true;
      $('add-cancel').disabled = true;
      if (savePreview) {
        const apply = savePreview;
        close();
        apply(fields);
        return;
      }
      // Someone who dates a ticket past the look-ahead limit should still see where it went.
      if (tooFar({ ...fields, status: original?.status ?? 'todo' })) state.showFar = true;
      if (id) {
        const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) =>
          JSON.stringify(value) !== JSON.stringify(original[key])));
        if (Object.keys(changes).length) {
          renderBoard(await loading.during(submit, () => api.editCard(id, changes, original), { label: 'Saving ticket' }));
        }
      } else {
        renderBoard(await loading.during(submit, () => api.addCard(fields), { label: 'Adding ticket' }));
      }
      close();
      if (id) focusTicketControl(id, '.edit-ticket', 0, { preventScroll: false });
    } catch (error) {
      $('ticket-error').textContent = error.message;
      window.addMenu.shake(form);
    } finally {
      submit.disabled = false;
      $('add-cancel').disabled = false;
    }
  }

  add.addEventListener('click', () => {
    const title = appendRow();
    numberRows();
    title.focus();
  });
  form.addEventListener('submit', save);
  $('add-cancel').addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!submit.disabled) close();
  });
  window.ticketEditor = { open, addOn: (day) => open(null, null, day) };
})();
