'use strict';

// Describe it: preview locally while typing and save only on explicit submission.
(() => {
  const api = window.ots;
  const { loading } = window;
  const { el, textButton } = window.tickets;
  const $ = (id) => document.getElementById(id);
  const dialog = $('import-dialog');
  const draft = $('import-text');
  const submit = $('import-submit');
  const preview = $('import-preview');
  const dueFormat = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const plural = (count) => `${count} ticket${count === 1 ? '' : 's'}`;
  let tickets = [];
  let saving = false;
  let revision = 0;
  const removed = new Set();
  // The menu bar window is this dialog alone. It is always open there, and closing it hides the window.
  const alone = location.hash === '#describe';
  const edited = new Map();
  // Keep edits on unchanged lines as the person continues typing, even for repeated titles.
  function withKeys(found) {
    const counts = new Map();
    return found.map((ticket) => {
      const text = ticket.sourceText ?? JSON.stringify(ticket);
      const count = counts.get(text) || 0;
      counts.set(text, count + 1);
      return { ...ticket, key: JSON.stringify([text, count]) };
    });
  }

  function say(text, error = false) {
    $('import-message').textContent = text;
    $('import-message').className = error ? 'form-error' : 'note';
  }

  function controls() {
    draft.readOnly = saving;
    submit.textContent = tickets.length ? `Add ${plural(tickets.length)}` : 'Add tickets';
    submit.disabled = saving || !tickets.length;
  }

  function show(found) {
    tickets = found.filter(({ key }) => !removed.has(key)).map((ticket) => ({ ...ticket, ...edited.get(ticket.key) }));
    preview.inert = false;
    preview.hidden = !tickets.length;
    preview.replaceChildren(...tickets.map((ticket, index) => {
      const row = el('li');
      const body = el('div', 'ticket-body');
      const due = ticket.dueAt ? dueFormat.format(new Date(ticket.dueAt)) : 'No date';
      body.append(el('span', 'ticket-title', ticket.title), el('span', 'ticket-course', [due, ticket.course].filter(Boolean).join(' · ')));
      for (const task of ticket.subtasks || []) {
        body.append(el('span', 'preview-subtask', `${task.done ? '✓' : '–'} ${task.title}`));
      }
      const edit = textButton('Edit', 'text-button preview-edit', () => {
        if (saving) return;
        window.ticketEditor.open(ticket, (fields) => {
          edited.set(ticket.key, fields);
          show(tickets);
          preview.children[index].querySelector('.preview-edit').focus();
        });
      });
      edit.setAttribute('aria-label', `Edit ${ticket.title}`);
      const remove = textButton('Remove', 'text-button', () => {
        if (saving) return;
        removed.add(ticket.key);
        show(tickets);
        (preview.children[index]?.lastChild || preview.lastElementChild?.lastChild || draft).focus();
      });
      remove.setAttribute('aria-label', `Remove ${ticket.title}`);
      row.append(body, edit, remove);
      return row;
    }));
    say(tickets.length ? `${plural(tickets.length)} ready. Check the dates before adding.` : '');
    controls();
  }

  async function refresh() {
    if (saving) return;
    const mine = ++revision;
    const text = draft.value;
    if (!text.trim()) {
      removed.clear();
      edited.clear();
      show([]);
      return;
    }
    // Keep the previous rows steady while typing, but never submit an outdated preview.
    submit.disabled = true;
    preview.inert = true;
    try {
      const found = withKeys(await api.previewTickets(text));
      if (mine !== revision || !dialog.open) return;
      const keys = new Set(found.map((ticket) => ticket.key));
      for (const collection of [removed, edited]) {
        for (const key of collection.keys()) if (!keys.has(key)) collection.delete(key);
      }
      show(found);
    } catch (error) {
      if (mine !== revision || !dialog.open) return;
      show([]);
      say(error.message, true);
    }
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (saving || submit.disabled || !tickets.length) return;
    const mine = ++revision;
    const current = () => mine === revision && dialog.open;
    try {
      saving = true;
      controls();
      const input = tickets.map(({ key, sourceText, ...ticket }) => ticket);
      const { added, updated, skipped, failed, error } = await loading.during(submit, () => api.addCards(input), { label: 'Adding tickets' });
      if (!current()) return;
      if (failed) {
        say(`${failed} could not be added. ${error} Correct the preview and retry.`, true);
        return;
      }
      draft.value = '';
      dialog.close();
      toast([added && `Added ${plural(added)}.`, updated && `Updated subtasks on ${plural(updated)}.`, skipped && `${skipped} already on the board.`].filter(Boolean).join(' '), 'info');
    } catch (error) {
      if (current()) say(error.message, true);
    } finally {
      if (current()) { saving = false; controls(); }
    }
  }

  function reset() {
    revision++;
    loading.cancel(submit);
    saving = false;
    // Closing the dialog keeps its draft, including corrections made in the preview.
    removed.clear();
    if (!draft.value.trim()) edited.clear();
    show([]);
  }

  function open() {
    reset();
    if (alone) dialog.show();
    else dialog.showModal();
    draft.focus();
    void refresh();
  }

  window.importTasks = { open };
  draft.addEventListener('input', refresh);
  $('import-form').addEventListener('submit', onSubmit);
  $('import-close').addEventListener('click', () => (alone ? api.hideDescribe() : dialog.close()));
  dialog.addEventListener('close', () => { if (!dialog.open) reset(); });
  if (alone) {
    document.body.classList.add('describe-window');
    dialog.addEventListener('close', open);
    window.addEventListener('focus', () => {
      if ($('ticket-dialog').open) return;
      draft.focus();
      void refresh(); // a draft left overnight has a new "tomorrow"
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.isComposing && !$('ticket-dialog').open) api.hideDescribe();
    });
    open();
  }
})();
