'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const insertions = [];
globalThis.window = {};
globalThis.document = {
  body: {
    insertAdjacentHTML: (position, html) => {
      insertions.push({ position, html });
    },
  },
  createElementNS: (ns, tag) => {
    const attrs = {};
    const children = [];
    const classes = [];
    return {
      ns,
      tag,
      attrs,
      children,
      classes,
      setAttribute: (name, value) => { attrs[name] = value; },
      append: (...nodes) => { children.push(...nodes); },
      classList: { add: (...names) => { classes.push(...names); } },
    };
  },
};

require('../src/renderer/connector-catalog.js');
const { GROUPS, NAMES, logo, groupOf } = globalThis.window.connectorCatalog;

test('every connector id belongs to one group and has a display name', () => {
  const seen = new Set();
  for (const group of GROUPS) {
    for (const id of group.ids) {
      assert.equal(seen.has(id), false, `duplicate connector id: ${id}`);
      seen.add(id);
      assert.equal(typeof NAMES[id], 'string', `missing display name for ${id}`);
      assert.ok(NAMES[id].length > 0, `empty display name for ${id}`);
    }
  }
});

test('groupOf returns the matching group and null for an unknown id', () => {
  for (const group of GROUPS) {
    for (const id of group.ids) {
      assert.equal(groupOf(id)?.id, group.id);
    }
  }
  assert.equal(groupOf('unknown-connector'), null);
});

test('logo mounts the sprite once and returns an svg referencing #lg-<id>', () => {
  assert.equal(insertions.length, 0);

  const first = logo('avenue');
  assert.equal(insertions.length, 1);
  assert.equal(first.attrs.width, '34');
  assert.equal(first.attrs.height, '34');
  assert.equal(first.children.length, 1);
  assert.equal(first.children[0].tag, 'use');
  assert.equal(first.children[0].attrs.href, '#lg-avenue');

  const second = logo('google', 24);
  assert.equal(insertions.length, 1, 'sprite should be inserted only once');
  assert.equal(second.attrs.width, '24');
  assert.equal(second.attrs.height, '24');
  assert.equal(second.children[0].attrs.href, '#lg-google');

  const sprite = insertions[0].html;
  for (const group of GROUPS) {
    for (const id of group.ids) {
      assert.ok(sprite.includes(`<symbol id="lg-${id}"`), `sprite missing <symbol id="lg-${id}">`);
    }
  }
});
