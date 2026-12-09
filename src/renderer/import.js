'use strict';

// Describe it (paste tasks): text in, a list of tickets to check, then onto the board. The board redraws itself from app:board.
(() => {
  const api = window.ots;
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

  function show() {
    const reviewing = tickets.length > 0;
    // The extraction is running: skeleton ticket rows stand in for the tickets still being found.
    $('import-reading').hidden = !(busy && !reviewing);
    $('import-input').hidden = reviewing || !$('import-reading').hidden;
    $('import-preview').hidden = !reviewing;
    $('import-back').hidden = !reviewing;
    $('import-back').disabled = busy;
    $('import-submit').textContent = reviewing ? `Add ${plural(tickets.length)}` : 'Make tickets';
    $('import-submit').disabled = busy || (!reviewing && !$('import-provider').value);
    $('import-preview').replaceChildren(...tickets.map((ticket, index) => {
      const row = el('li');
      const body = el('div', 'ticket-body');
      const due = ticket.dueAt ? new Date(ticket.dueAt).toLocaleString([], DUE) : 'No date';
      body.append(el('span', 'ticket-title', ticket.title), el('span', 'ticket-course', [due, ticket.course].filter(Boolean).join(' · ')));
      const remove = textButton('Remove', 'text-button', () => { tickets = tickets.filter((_, other) => other !== index); say(''); show(); $('import-submit').focus(); });
      remove.setAttribute('aria-label', `Remove ${ticket.title}`);
      remove.disabled = busy;
      row.append(body, remove);
      return row;
    }));
  }

  async function loadProviders(mine) {
    const providers = await api.aiProviders();
    if (mine !== run) return;
    const select = $('import-provider');
    select.replaceChildren(new Option('Choose a model', ''), ...providers.map(({ id, label }) => new Option(label, id)));
    const last = localStorage.getItem(PROVIDER_KEY);
    const local = providers.find(({ id }) => id.startsWith('ollama:') || id.startsWith('lmstudio:'));
    select.value = providers.some(({ id }) => id === last) ? last : (local?.id ?? '');
    if (!providers.length) say('No model found. Start Ollama or LM Studio, or install Claude Code or Codex.', true);
    show();
  }

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const mine = ++run;
    busy = true;
    show();
    try {
      if (tickets.length) {
        const { added, skipped, failed } = await api.addCards(tickets);
        if (mine !== run) return;
        tickets = [];
        $('import-text').value = '';
        $('import-dialog').close();
        toast([`Added ${plural(added)}.`, skipped && `${skipped} already on the board.`, failed && `${failed} could not be added.`].filter(Boolean).join(' '), failed > 0 ? 'error' : 'info');
      } else {
        const provider = $('import-provider').value;
        say('Reading your tasks. A local model can take a moment to load.');
        const found = await api.aiExtract(provider, $('import-text').value);
        if (mine !== run) return;
        localStorage.setItem(PROVIDER_KEY, provider);
        tickets = found;
        say('Check the dates, then add.');
      }
    } catch (error) {
      if (mine === run) say(error.message, true);
    } finally {
      if (mine === run) { busy = false; show(); }
    }
  }

  function reset() {
    run += 1;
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
  $('import-dialog').addEventListener('close', () => { run += 1; busy = false; });
})();
