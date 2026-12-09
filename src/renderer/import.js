'use strict';

// Describe it (paste tasks): text in, a list of tickets to check, then onto the board. The board redraws itself from app:board.
(() => {
  const api = window.ots;
  const { loading } = window;
  const { el, textButton } = window.tickets;
  const $ = (id) => document.getElementById(id);
  const PROVIDER_KEY = 'importProvider';
  const DUE = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  const plural = (count) => `${count} ticket${count === 1 ? '' : 's'}`;
  let tickets = [];
  let busy = false;
  // Closing or going back makes an answer still on its way irrelevant.
  let run = 0;

  function say(text, isError = false) {
    $('import-message').textContent = text;
    $('import-message').className = isError ? 'form-error' : 'note';
    if (isError) window.addMenu.shake($('import-form'));
  }

  function show({ reveal = false } = {}) {
    const reviewing = tickets.length > 0;
    const workspace = $('import-workspace');
    workspace.classList.toggle('is-reviewing', reviewing);
    $('import-input').inert = reviewing;
    $('import-text').readOnly = busy;
    $('import-provider').disabled = busy || !$('import-provider').options.length;
    $('import-preview').hidden = !reviewing;
    $('import-back').hidden = !reviewing;
    $('import-back').disabled = busy;
    $('import-submit').textContent = reviewing ? `Add ${plural(tickets.length)}` : 'Make tickets';
    $('import-submit').disabled = busy || (!reviewing && !$('import-provider').value);
    const preview = $('import-preview');
    const rows = tickets.map((ticket, index) => {
      const row = el('li');
      const body = el('div', 'ticket-body');
      const due = ticket.dueAt ? new Date(ticket.dueAt).toLocaleString([], DUE) : 'No date';
      body.append(el('span', 'ticket-title', ticket.title), el('span', 'ticket-course', [due, ticket.course].filter(Boolean).join(' · ')));
      const remove = textButton('Remove', 'text-button', () => { tickets = tickets.filter((_, other) => other !== index); say(''); show(); $('import-submit').focus(); });
      remove.setAttribute('aria-label', `Remove ${ticket.title}`);
      remove.disabled = busy;
      row.append(body, remove);
      return row;
    });
    preview.replaceChildren(...rows);
    if (reveal) loading.enter(rows);
  }

  function previewPlaceholder() {
    const list = el('ul', 'import-preview import-preview-skeleton');
    for (let index = 0; index < 3; index += 1) {
      const row = el('li');
      const body = el('div', 'ticket-body');
      body.append(el('span', 'skeleton connector-skeleton-name'), el('span', 'skeleton connector-skeleton-status'));
      row.append(body, el('span', 'skeleton connector-skeleton-button'));
      list.append(row);
    }
    return list;
  }

  async function loadProviders(mine) {
    const providers = await loading.during($('import-model'), () => api.aiProviders(), {
      placeholder: () => el('span', 'skeleton import-model-skeleton'),
    });
    if (mine !== run || !$('import-dialog').open) return;
    const select = $('import-provider');
    select.replaceChildren(new Option('Choose a model', ''), ...providers.map(({ id, label }) => new Option(label, id)));
    const last = localStorage.getItem(PROVIDER_KEY);
    const local = providers.find(({ id }) => id.startsWith('ollama:') || id.startsWith('lmstudio:'));
    select.value = providers.some(({ id }) => id === last) ? last : (local?.id ?? '');
    if (!providers.length) say('No model found. Start Ollama or LM Studio, or install Claude Code or Codex.', true);
    show();
    loading.enter([select]);
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || $('import-submit').disabled) return;
    const mine = ++run;
    busy = true;
    show();
    let reveal = false;
    try {
      if (tickets.length) {
        const { added, skipped, failed } = await loading.during($('import-submit'), () => api.addCards(tickets), {
          label: 'Adding tickets',
        });
        if (mine !== run || !$('import-dialog').open) return;
        tickets = [];
        $('import-text').value = '';
        $('import-dialog').close();
        toast([`Added ${plural(added)}.`, skipped && `${skipped} already on the board.`, failed && `${failed} could not be added.`].filter(Boolean).join(' '), failed > 0 ? 'error' : 'info');
      } else {
        const provider = $('import-provider').value;
        const draft = $('import-text').value;
        say('');
        const found = await loading.during($('import-workspace'), () =>
          loading.during($('import-submit'), () => api.aiExtract(provider, draft), { label: 'Reading tasks' }),
        { placeholder: previewPlaceholder, label: 'Loading ticket preview' });
        if (mine !== run || !$('import-dialog').open) return;
        localStorage.setItem(PROVIDER_KEY, provider);
        tickets = found;
        reveal = found.length > 0;
        say(reveal ? 'Check the dates, then add.' : 'No tasks found. Try adding more detail.');
      }
    } catch (error) {
      if (mine === run) say(error.message, true);
    } finally {
      if (mine === run && $('import-dialog').open) { busy = false; show({ reveal }); }
    }
  }

  function reset() {
    run += 1;
    for (const id of ['import-model', 'import-workspace', 'import-submit']) loading.cancel($(id));
    busy = false;
    tickets = [];
    say('');
    show();
  }

  function open() {
    $('import-provider').replaceChildren();
    reset();
    $('import-dialog').showModal();
    $('import-text').focus();
    const mine = run;
    loadProviders(mine).catch((error) => { if (mine === run) say(error.message, true); });
  }
  window.importTasks = { open };
  $('import-provider').addEventListener('change', show);
  $('import-form').addEventListener('submit', submit);
  $('import-back').addEventListener('click', () => { reset(); $('import-text').focus(); });
  $('import-close').addEventListener('click', () => $('import-dialog').close());
  $('import-dialog').addEventListener('close', () => { if (!$('import-dialog').open) reset(); });
})();
