'use strict';

// Describe it: typing only invokes the offline parser. Other providers require an explicit submit.
(() => {
  const api = window.ots;
  const { loading } = window;
  const { el, textButton } = window.tickets;
  const $ = (id) => document.getElementById(id);
  const dialog = $('import-dialog');
  const draft = $('import-text');
  const select = $('import-provider');
  const submit = $('import-submit');
  const preview = $('import-preview');
  const dueFormat = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const plural = (count) => `${count} ticket${count === 1 ? '' : 's'}`;
  let tickets = [];
  let saving = false;
  let reading = false;
  let session = 0;
  let revision = 0;
  const removed = new Set();
  const keyOf = (ticket) => ticket.sourceText ?? JSON.stringify(ticket);

  function say(text, error = false) {
    $('import-message').textContent = text;
    $('import-message').className = error ? 'form-error' : 'note';
  }

  function controls() {
    const busy = saving || reading;
    draft.readOnly = busy;
    select.disabled = saving || select.options.length < 2;
    submit.textContent = tickets.length ? `Add ${plural(tickets.length)}` : select.value === 'instant' ? 'Add tickets' : 'Make tickets';
    submit.disabled = busy || !draft.value.trim() || (!tickets.length && select.value === 'instant');
    $('import-back').hidden = !reading;
  }

  function show(found) {
    tickets = found.filter((ticket) => !removed.has(keyOf(ticket)));
    preview.inert = false;
    preview.hidden = !tickets.length;
    preview.replaceChildren(...tickets.map((ticket, index) => {
      const row = el('li');
      const body = el('div', 'ticket-body');
      const due = ticket.dueAt ? dueFormat.format(new Date(ticket.dueAt)) : 'No date';
      body.append(el('span', 'ticket-title', ticket.title), el('span', 'ticket-course', [due, ticket.course].filter(Boolean).join(' · ')));
      const remove = textButton('Remove', 'text-button', () => {
        if (saving) return;
        removed.add(keyOf(ticket));
        show(tickets);
        (preview.children[index]?.lastChild || preview.lastElementChild?.lastChild || draft).focus();
      });
      remove.setAttribute('aria-label', `Remove ${ticket.title}`);
      row.append(body, remove);
      return row;
    }));
    say(tickets.length ? `${plural(tickets.length)} ready. Check the dates before adding.` : '');
    controls();
  }

  async function refresh() {
    if (saving) return;
    const mine = ++revision;
    reading = false;
    loading.cancel(submit);
    const text = draft.value;
    if (!text.trim() || select.value !== 'instant') {
      removed.clear();
      show([]);
      return;
    }
    // Keep the previous rows steady while typing, but never submit an outdated preview.
    submit.disabled = true;
    preview.inert = true;
    try {
      const found = await api.aiExtract('instant', text);
      if (mine !== revision || !dialog.open) return;
      for (const key of removed) {
        if (!found.some((ticket) => keyOf(ticket) === key)) removed.delete(key);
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
    if (saving || reading || submit.disabled) return;
    const mine = ++revision;
    const current = () => mine === revision && dialog.open;
    try {
      if (!tickets.length) {
        removed.clear();
        reading = true;
        controls();
        say('Reading tasks…');
        const found = await loading.during(submit, () => api.aiExtract(select.value, draft.value), { label: 'Reading tasks' });
        if (current()) show(found);
        return;
      }
      saving = true;
      controls();
      const { added, skipped, failed } = await loading.during(submit, () => api.addCards(tickets), { label: 'Adding tickets' });
      if (!current()) return;
      if (failed) {
        say(`Added ${added}. ${failed} could not be added. Retry to add the missing tickets.`, true);
        return;
      }
      draft.value = '';
      dialog.close();
      toast([`Added ${plural(added)}.`, skipped && `${skipped} already on the board.`].filter(Boolean).join(' '), 'info');
    } catch (error) {
      if (current()) say(error.message, true);
    } finally {
      if (current()) { saving = reading = false; controls(); }
    }
  }

  function reset() {
    session++;
    revision++;
    loading.cancel(submit);
    saving = reading = false;
    removed.clear();
    show([]);
  }

  function open() {
    select.replaceChildren(new Option('Instant (on this device)', 'instant'));
    select.value = 'instant';
    reset();
    dialog.showModal();
    draft.focus();
    void refresh();
    const mine = session;
    api.aiProviders().then((providers) => {
      if (mine !== session || !dialog.open) return;
      select.append(...providers.map(({ id, label }) => new Option(label, id)));
      select.disabled = saving || !providers.length;
    }).catch(() => { /* Optional models are unavailable. */ });
  }

  window.importTasks = { open };
  draft.addEventListener('input', refresh);
  select.addEventListener('change', refresh);
  $('import-form').addEventListener('submit', onSubmit);
  $('import-back').addEventListener('click', () => { select.value = 'instant'; void refresh(); draft.focus(); });
  $('import-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (!dialog.open) reset(); });
})();
