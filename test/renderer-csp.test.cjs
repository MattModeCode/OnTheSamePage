'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const RENDERER_DIR = path.join(__dirname, '..', 'src', 'renderer');

test('index.html contains no inline styles, inline event handlers, or inline scripts', async () => {
  const html = await fs.readFile(path.join(RENDERER_DIR, 'index.html'), 'utf8');

  assert.equal(/\sstyle\s*=/i.test(html), false, 'index.html must not have style="..." attributes');
  assert.equal(/<style[\s>]/i.test(html), false, 'index.html must not have <style> elements');
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'index.html must not have on*= event handler attributes');

  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
  for (const [, attrs] of scripts) {
    assert.ok(/\bsrc\s*=/i.test(attrs), 'every <script> in index.html must have a src attribute');
  }
});

test('renderer scripts do not set inline style attributes or inject HTML', async () => {
  const entries = await fs.readdir(RENDERER_DIR, { withFileTypes: true });
  const jsFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.js')).map((entry) => entry.name);

  for (const file of jsFiles) {
    const source = await fs.readFile(path.join(RENDERER_DIR, file), 'utf8');

    assert.equal(/\.setAttribute\s*\(\s*['"`]style['"`]/.test(source), false, `${file} must not call setAttribute('style', ...)`);
    assert.equal(/\.innerHTML\b/.test(source), false, `${file} must not use innerHTML`);
    assert.equal(/\.outerHTML\b/.test(source), false, `${file} must not use outerHTML`);

    const insertMatches = source.match(/\.insertAdjacentHTML\b/g) || [];
    if (file === 'connector-catalog.js') {
      assert.ok(insertMatches.length <= 1, 'connector-catalog.js may use insertAdjacentHTML at most once for its sprite');
    } else {
      assert.equal(insertMatches.length, 0, `${file} must not use insertAdjacentHTML`);
    }
  }
});
