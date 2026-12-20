'use strict';

// The board's Add menu: a real menu (arrows, Home, End, Esc, click outside) over two ways to add a ticket.
(() => {
  const $ = (id) => document.getElementById(id);
  const button = $('add-menu-button');
  const menu = $('add-menu');
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  // Opening the form or dialog is wired in at click time: renderer.js and import.js load after this file.
  const ACTIONS = { describe: () => window.importTasks.open(), fill: () => window.ticketEditor.open() };

  // Replays the shared .shake class on a form after an error.
  function shake(element) {
    element.classList.remove('shake');
    void element.offsetWidth;
    element.classList.add('shake');
  }

  function open(focusIndex = 0) {
    menu.hidden = false;
    menu.classList.remove('pop');
    void menu.offsetWidth;
    menu.classList.add('pop');
    button.setAttribute('aria-expanded', 'true');
    items[focusIndex].focus();
  }

  function close(returnFocus = true) {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) button.focus();
  }

  function move(step) {
    const at = items.indexOf(document.activeElement);
    items[(at + step + items.length) % items.length].focus();
  }

  button.addEventListener('click', () => (menu.hidden ? open() : close()));
  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); open(0); }
    if (event.key === 'ArrowUp') { event.preventDefault(); open(items.length - 1); }
  });
  menu.addEventListener('keydown', (event) => {
    const keys = { ArrowDown: () => move(1), ArrowUp: () => move(-1), Home: () => items[0].focus(), End: () => items.at(-1).focus(), Escape: () => close(), Tab: () => close(false) };
    const act = keys[event.key];
    if (!act) return;
    if (event.key !== 'Tab') event.preventDefault();
    act();
  });
  for (const item of items) {
    item.addEventListener('click', () => { close(); ACTIONS[item.dataset.action](); });
  }
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !event.target.closest('.add-wrap')) close(false);
  });

  window.addMenu = { shake, close };
})();
