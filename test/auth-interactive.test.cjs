'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { SignIn, TIMEOUT_MS } = require('../src/auth/signin.cjs');
const { MICROSOFT_REJECT_MS, MICROSOFT_HOST } = require('../src/auth/flows.cjs');
const { LONCAPA_HOST } = require('../src/sites.cjs');
const { digits } = require('../src/renderer/signin-panel.js');

const MS = `https://${MICROSOFT_HOST}/fixture`;
const LC = `https://${LONCAPA_HOST}/adm/roles`;
const DONE = 'https://avenue.cllmcmaster.ca/d2l/home';
const SECRET = 'fixture-secret-DO-NOT-LOG';
const ACCOUNT = 'demo@example.invalid';

class Input {
  get value() { return this.typed || ''; }
  set value(value) { this.typed = value; }
}

function fixture(name, click) {
  const markup = name ? readFileSync(join(__dirname, 'fixtures/session', `interactive-${name}.html`), 'utf8') : '';
  // Minimal DOM for these static fixtures. Run the production scripts with the same selectors and
  // host checks used by the hidden browser. Each click advances the scripted page in the test.
  const nodes = [];
  const stack = [];
  function matches(node, selector) {
    return selector.split(',').some((part) => {
      const [leaf, ...ancestors] = part.trim().split(/\s* > \s*|\s+/).reverse();
      const tag = /^[a-z][a-z0-9]*/i.exec(leaf)?.[0];
      const id = /#([\w-]+)/.exec(leaf)?.[1];
      const cls = /\.([\w-]+)/.exec(leaf)?.[1];
      const attributes = [...leaf.matchAll(/\[([\w-]+)(?:(\*=|=)"([^"]*)")?\]/g)];
      return (!tag || tag === node.tag) && (!id || id === node.attrs.id)
        && (!cls || node.attrs.class?.split(' ').includes(cls))
        && attributes.every(([, key, operator, value]) => Object.hasOwn(node.attrs, key)
          && (!operator || (operator === '=' ? node.attrs[key] === value : node.attrs[key].includes(value))))
        && (!ancestors.length || (node.parent && matches(node.parent, ancestors.reverse().join(' '))));
    });
  }
  const select = (selector, parent) => nodes.filter((node) => (!parent || parent.contains(node)) && matches(node, selector));
  for (const token of markup.match(/<[^>]*>|[^<]+/g) || []) {
    const open = /^<([a-z0-9]+)\b([^>]*)>/i.exec(token);
    if (open) {
      const [, tag, attributes] = open;
      const attrs = Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [key, value || '']));
      const node = Object.assign(new Input(), {
        tag, attrs, parent: stack.at(-1), textContent: '', offsetParent: Object.hasOwn(attrs, 'hidden') ? null : {},
        checked: Object.hasOwn(attrs, 'checked'),
        click() { if (attrs.type === 'checkbox') this.checked = !this.checked; click(this, nodes); },
        focus() {},
        dispatchEvent() {},
        removeAttribute(key) { delete attrs[key]; },
        contains(child) { return child.parent === this || Boolean(child.parent && this.contains(child.parent)); },
        querySelector(selector) { return select(selector, this)[0] || null; },
      });
      nodes.push(node);
      if (tag !== 'input') stack.push(node);
    } else if (token.startsWith('</')) stack.pop();
    else if (!token.startsWith('<')) for (const node of stack) { node.textContent += token; }
  }
  const body = select('body')[0] || { textContent: '' };
  return {
    body: { innerText: body.textContent },
    readyState: 'complete',
    querySelector: (selector) => select(selector)[0] || null,
    querySelectorAll: select,
  };
}

function scenario(initial, { site = 'avenue', react = () => {}, onStep, ...overrides } = {}) {
  let current = initial;
  let clock = 0;
  const steps = [];
  const calls = [];
  const logs = [];
  const statuses = [];
  const saved = [];
  const pending = [];
  const identities = [];
  const notes = [];
  let doc;
  function show(name, url = site === 'loncapa' ? LC : MS) {
    current = { name, url };
    doc = fixture(name, (node, nodes) => {
      react({ node, nodes, name, show, site });
    });
  }
  show(initial);
  const runner = new SignIn({
    execute: async (_site, fn, argument, options) => {
      if (fn.name !== 'inspectAuthPage') calls.push({ fn: fn.name, argument, options, at: clock });
      if (options?.host) assert.equal(new URL(current.url).hostname, options.host);
      return runInNewContext(`(${fn.toString()})(${JSON.stringify(argument)})`, {
        document: doc, location: new URL(current.url), HTMLInputElement: Input, Event,
        setTimeout: (callback) => callback(),
      });
    },
    navigate: async () => {},
    getCredentials: async () => { throw new Error('Interactive mode used the stored password'); },
    log: (message) => logs.push(message),
    onStatus: (_site, status) => statuses.push(status),
    onPending: (markers) => pending.push(markers),
    notify: (title) => notes.push(title),
    now: () => clock,
    sleep: async (duration) => { clock += duration; await new Promise(setImmediate); },
    ...overrides,
  });
  function open() {
    let callbackError;
    const info = runner.open(site, {
      onStep(packet) {
        const copy = structuredClone(packet);
        steps.push(copy);
        try { onStep?.(copy, { answer, show, runner, clock }); }
        catch (error) { callbackError = error; runner.cancel(site, packet.attempt); }
      },
      readIdentity: () => ({ email: site === 'loncapa' ? 'fixture-user' : ACCOUNT, domain: 'fixture-domain' }),
      savePassword: (account, password) => saved.push({ account, password }),
      saveIdentity: (patch) => identities.push(patch),
    });
    return { ...info, complete: runner.ensure(site).then((ok) => {
      if (callbackError) throw callbackError;
      return ok;
    }) };
  }
  function answer(packet, payload) {
    return runner.answer(site, packet.attempt, packet.stepId, payload);
  }
  return { open, steps, calls, logs, statuses, saved, pending, identities, notes, runner, show, answer };
}

test('email reads live copy and types an address on its own host', async () => {
  const flow = scenario('email', {
    onStep(packet, { answer }) {
      if (packet.step === 'email') assert.ok(answer(packet, { value: ACCOUNT }));
    },
    react({ node, nodes, show }) {
      if (node.attrs.id === 'idSIButton9') {
        assert.equal(nodes.find((field) => field.attrs.name === 'loginfmt').value, ACCOUNT);
        show('password');
      }
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.equal(flow.steps[0].title, 'Sign in to Fixture University');
  assert.equal(flow.steps[0].body, 'Use your fixture account.');
  assert.equal(flow.calls[0].options.host, MICROSOFT_HOST);
  assert.equal(flow.steps[1].step, 'password');
});

test('password submits once and remembers only when accepted', async () => {
  const flow = scenario('password', {
    onStep(packet, { answer }) {
      if (packet.step === 'password') {
        assert.equal(packet.email, ACCOUNT);
        assert.ok(answer(packet, { value: SECRET, remember: true }));
        assert.equal(answer(packet, { value: 'do not submit again' }), false);
      }
    },
    react({ node, nodes, show }) {
      if (node.attrs.id === 'idSIButton9') {
        assert.equal(nodes.find((field) => field.attrs.name === 'passwd').value, SECRET);
        assert.equal(flow.saved.length, 0);
        show('stay');
      }
      if (node.attrs.id === 'idBtn_Back') show(null, DONE);
    },
  });
  const attempt = flow.open();
  while (!flow.steps.some((packet) => packet.step === 'stay')) await new Promise(setImmediate);
  const stay = flow.steps.at(-1);
  flow.answer(stay, { value: 'no' });
  assert.equal(await attempt.complete, true);
  assert.deepEqual(flow.saved, [{ account: 'mcmaster', password: SECRET }]);
  assert.equal(flow.calls.filter(({ fn }) => fn === 'fillAndSubmit').length, 1);
  assert.ok(Number.isFinite(flow.pending[0].mcmaster));
  assert.deepEqual(flow.pending[1], {});
});

test('wrong password ends the attempt even when the site echoes the password', async () => {
  const flow = scenario('password', {
    onStep(packet, { answer }) {
      if (packet.step === 'password') answer(packet, { value: SECRET, remember: true });
    },
    react({ node, show }) {
      if (node.attrs.id === 'idSIButton9') show('password-error');
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.deepEqual(flow.steps.map(({ step }) => step), ['password', 'failed']);
  assert.match(flow.steps[1].error, /Fixture rejected the password/);
  assert.ok(!flow.steps[1].error.includes(SECRET.slice(0, 12)), 'redact a password echo even when it crosses the display limit');
  assert.ok(!flow.steps[1].error.includes(ACCOUNT));
  assert.equal(flow.calls.length, 1);
  assert.deepEqual(flow.saved, []);
  assert.equal(flow.runner.blocked.mcmaster, '');
  assert.deepEqual(flow.notes, []);
  assert.deepEqual(flow.pending.at(-1), {});
  assert.equal(flow.runner.submitted.avenue, false);
  assert.ok(!JSON.stringify([flow.logs, flow.statuses, flow.steps, flow.runner.status, flow.runner.blocked, flow.pending]).includes(SECRET));
});

test('password refusal on a replacement screen ends the attempt and keeps the entered email', async () => {
  const flow = scenario('email', {
    onStep(packet, { answer }) {
      if (packet.step === 'email') answer(packet, { value: ACCOUNT });
      if (packet.step === 'password') answer(packet, { value: SECRET, remember: true });
    },
    react({ node, name, show }) {
      if (node.attrs.id !== 'idSIButton9') return;
      if (name === 'email') show('password');
      if (name === 'password') {
        show('password-refused');
        throw new Error('The page changed after submission');
      }
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.deepEqual(flow.steps.map(({ step }) => step), ['email', 'password', 'failed']);
  assert.equal(flow.steps.at(-1).field, 'password');
  assert.equal(flow.steps.at(-1).error, 'That password did not match our records.');
  assert.equal(flow.steps.at(-1).email, ACCOUNT);
  assert.equal(flow.steps.at(-1).recoverable, true);
  assert.deepEqual(flow.saved, []);
  assert.equal(flow.calls.filter(({ argument }) => argument?.value === SECRET).length, 1);
  assert.deepEqual(flow.pending.at(-1), {});
});

test('checking a candidate password uses the live rejection without writing or exposing it', async () => {
  const flow = scenario('password', {
    blocked: { mcmaster: 'Existing saved password was refused.' },
    react({ node, show }) {
      if (node.attrs.id !== 'idSIButton9') return;
      show('password-error');
      throw new Error('The page changed after submission');
    },
  });
  assert.equal(await flow.runner.ensure('avenue', { credentials: { email: ACCOUNT, password: SECRET } }), false);
  assert.match(flow.runner.status.avenue.message, /not accepted/);
  assert.equal(flow.runner.blocked.mcmaster, 'Existing saved password was refused.');
  assert.deepEqual(flow.pending.at(-1), {});
  assert.equal(flow.calls.length, 1);
  assert.ok(!JSON.stringify([flow.logs, flow.notes, flow.statuses, flow.runner.blocked]).includes(SECRET));
});

test('LON-CAPA rejection keeps the typed username and retries only in a new attempt', async () => {
  const flow = scenario('loncapa', {
    site: 'loncapa',
    onStep(packet, { answer }) {
      if (packet.step === 'loncapa') answer(packet, { username: 'new-fixture-user', password: SECRET, remember: true });
    },
    react({ node, show }) { if (node.attrs.type === 'submit') show('loncapa-refused'); },
  });
  assert.equal(await flow.open().complete, false);
  assert.equal(flow.calls.length, 1);
  assert.deepEqual(flow.saved, []);
  const { step, field, error, username, recoverable } = flow.steps.at(-1);
  assert.deepEqual({ step, field, error, username, recoverable }, {
    step: 'failed', field: 'loncapa', error: 'The username or password is incorrect.',
    username: 'new-fixture-user', recoverable: true,
  });
});

test('a typed McMaster address is saved as the MacID only after the site accepts the password', async () => {
  const flow = scenario('email', {
    onStep(packet, { answer }) {
      if (packet.step === 'email') answer(packet, { value: 'Fixture.User@McMaster.ca' });
      if (packet.step === 'password') answer(packet, { value: SECRET });
      if (packet.step === 'stay') answer(packet, { value: 'no' });
    },
    react({ node, name, show }) {
      if (name === 'email' && node.attrs.id === 'idSIButton9') show('password');
      else if (name === 'password' && node.attrs.id === 'idSIButton9') {
        assert.deepEqual(flow.identities, []);
        show('stay');
      } else if (node.attrs.id === 'idBtn_Back') show(null, DONE);
    },
  });
  assert.equal(await flow.open().complete, true);
  assert.deepEqual(flow.identities, [{ macId: 'Fixture.User' }]);
  assert.deepEqual(flow.saved, []);
});

test('a non-McMaster address and a rejected password save no account name', async () => {
  const flow = scenario('email', {
    onStep(packet, { answer }) {
      if (packet.step === 'email') answer(packet, { value: ACCOUNT });
      if (packet.step === 'password') answer(packet, { value: SECRET });
    },
    react({ node, name, show }) {
      if (node.attrs.id !== 'idSIButton9') return;
      show(name === 'email' ? 'password' : 'password-error');
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.equal(flow.steps.at(-1).step, 'failed');
  assert.deepEqual(flow.identities, []);
});

test('a success without Remember lifts an earlier block', async () => {
  const flow = scenario('password', {
    blocked: { mcmaster: 'Microsoft did not accept the password.' },
    onStep(packet, { answer }) {
      if (packet.step === 'password') answer(packet, { value: SECRET });
      if (packet.step === 'stay') answer(packet, { value: 'no' });
    },
    react({ node, show }) {
      if (node.attrs.id === 'idSIButton9') show('stay');
      if (node.attrs.id === 'idBtn_Back') show(null, DONE);
    },
  });
  assert.equal(await flow.open().complete, true);
  assert.deepEqual(flow.saved, []);
  assert.equal(flow.runner.blocked.mcmaster, '');
});

test('an interactive approval keeps the waiting status but sends no OS notification', async () => {
  const flow = scenario('approve', {
    onStep(packet, { show }) { if (packet.step === 'approve') show(null, DONE); },
  });
  assert.equal(await flow.open().complete, true);
  assert.ok(flow.statuses.some(({ value, mfaNumber }) => value === 'waiting-mfa' && mfaNumber === '47'));
  assert.deepEqual(flow.notes, []);
});

test('a success that needed no password still lifts an earlier block', async () => {
  const flow = scenario('approve', {
    blocked: { mcmaster: 'McMaster sign-in did not finish after the password went in.' },
    onStep(packet, { show }) { if (packet.step === 'approve') show(null, DONE); },
  });
  assert.equal(await flow.open().complete, true);
  assert.equal(flow.runner.blocked.mcmaster, '');
});

test('a code that goes through while the page navigates still finishes the attempt', async () => {
  const flow = scenario('app-code', {
    onStep(packet, { answer }) { if (packet.step === 'code') assert.ok(answer(packet, { value: '001234' })); },
    react({ node, show }) { if (node.attrs.id === 'idSubmit_SAOTCC_Continue') show(null, DONE); },
  });
  const execute = flow.runner.execute;
  flow.runner.execute = async (site, fn, ...rest) => {
    const result = await execute(site, fn, ...rest);
    if (fn.name === 'actOnChallenge') throw new Error('Execution context was destroyed.');
    return result;
  };
  assert.equal(await flow.open().complete, true);
  assert.deepEqual(flow.steps.map(({ step }) => step), ['code', 'done']);
  assert.equal(flow.calls.filter(({ fn }) => fn === 'actOnChallenge').length, 1);
  assert.ok(!JSON.stringify(flow.logs).includes('001234'));
});

test('a concurrent password save keeps the marker until the live attempt accepts the password', async () => {
  const flow = scenario('password', {
    onStep(packet, { answer, runner }) {
      if (packet.step === 'password') answer(packet, { value: SECRET });
      if (packet.step === 'code') {
        assert.deepEqual(runner.pending, {});
        assert.equal(runner.submitted.avenue, false);
        runner.cancel(packet.site, packet.attempt);
      }
    },
    react({ node, show }) {
      if (node.attrs.id !== 'idSIButton9') return;
      const marker = flow.runner.pending.mcmaster;
      assert.ok(Number.isFinite(marker));
      flow.runner.unblock('mcmaster');
      assert.equal(flow.runner.pending.mcmaster, marker);
      show('app-code');
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.deepEqual(flow.steps.map(({ step }) => step), ['password', 'code', 'cancelled']);
  assert.equal(flow.runner.blocked.mcmaster, '');
});

test('a lingering password page still waits for MICROSOFT_REJECT_MS and never resubmits', async () => {
  let failedAt;
  const flow = scenario('password', {
    onStep(packet, { answer, clock }) {
      if (packet.step === 'password') answer(packet, { value: SECRET });
      if (packet.step === 'failed') failedAt = clock;
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.equal(flow.calls.length, 1);
  assert.ok(failedAt - flow.calls[0].at > MICROSOFT_REJECT_MS);
});

test('approval displays the live number and advances when the page moves on', async () => {
  const flow = scenario('approve', {
    onStep(packet, { show }) {
      if (packet.step !== 'approve') return;
      assert.equal(packet.number, '47');
      assert.equal(packet.canSwitch, true);
      assert.equal(packet.body, 'Match the number in the fixture app.');
      show(null, DONE);
    },
  });
  assert.equal(await flow.open().complete, true);
  assert.deepEqual(flow.steps.map(({ step }) => step), ['approve', 'done']);
  assert.deepEqual(flow.calls, []);
});

test('switch opens the live options list and the selected tile opens app code', async () => {
  const flow = scenario('approve', {
    onStep(packet, { answer, runner }) {
      if (packet.step === 'approve') assert.ok(answer(packet, { switch: true }));
      if (packet.step === 'options') {
        assert.deepEqual(packet.options, [
          { id: '0', label: 'Approve a request', hint: 'Match the number' },
          { id: '1', label: 'Use a verification code', hint: 'From your fixture app' },
          { id: '2', label: 'Text +X XXXXXXXX21', hint: 'We will send you a code' },
        ]);
        assert.equal(answer(packet, { choice: 'missing' }), false);
        assert.ok(answer(packet, { choice: '1' }));
      }
      if (packet.step === 'code') {
        assert.equal(packet.kind, 'app');
        runner.cancel(packet.site, packet.attempt);
      }
    },
    react({ node, show }) {
      if (node.attrs.id === 'signInAnotherWay') show('options');
      if (node.attrs['data-value'] === 'otp') show('app-code');
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.deepEqual(flow.calls.map(({ argument }) => argument.action), ['switch', 'choice']);
});

for (const kind of ['app', 'sms']) {
  test(`${kind} code reads instructions and verifies six digits`, async () => {
    const flow = scenario(kind === 'sms' ? 'options' : 'app-code', {
      onStep(packet, { answer }) {
        if (packet.step === 'options') assert.ok(answer(packet, { choice: '2' }));
        if (packet.step !== 'code') return;
        assert.equal(packet.kind, kind);
        if (kind === 'sms') assert.equal(packet.hint, '+X XXXXXXXX21');
        assert.equal(answer(packet, { value: 'x00000' }), false);
        assert.ok(answer(packet, { value: '001234', trust: true }));
      },
      react({ node, nodes, show }) {
        if (node.attrs['data-value'] === 'sms') show('sms-code');
        if (node.attrs.id === 'idSubmit_SAOTCC_Continue') {
          assert.equal(nodes.find((field) => field.attrs.autocomplete === 'one-time-code').value, '001234');
          if (kind === 'app') assert.ok(nodes.find((field) => field.attrs.type === 'checkbox').checked);
          show(null, DONE);
        }
      },
    });
    assert.equal(await flow.open().complete, true);
    assert.ok(!JSON.stringify(flow.steps).includes('001234'));
  });
}

test('wrong code offers two retries and the third rejection ends recoverably', async () => {
  let rejection = 0;
  const flow = scenario('app-code', {
    onStep(packet, { answer }) {
      if (packet.step === 'code') assert.ok(answer(packet, { value: '000001' }));
    },
    react({ node, show }) {
      if (node.attrs.id === 'idSubmit_SAOTCC_Continue') show('code-error', `${MS}?rejection=${++rejection}`);
    },
  });
  assert.equal(await flow.open().complete, false);
  assert.deepEqual(flow.steps.map(({ step, stepId }) => [step, stepId]), [['code', 1], ['code', 2], ['code', 3], ['failed', 4]]);
  assert.match(flow.steps[1].error, /expected verification code/);
  assert.match(flow.steps[2].error, /expected verification code/);
  assert.equal(flow.steps[3].recoverable, true);
  assert.equal(flow.calls.length, 3);
  assert.equal(flow.runner.blocked.mcmaster, '');
});

for (const value of ['yes', 'no']) {
  test(`stay signed in clicks "${value}" and applies the hide checkbox`, async () => {
    const flow = scenario('stay', {
      onStep(packet, { answer }) {
        if (packet.step !== 'stay') return;
        assert.equal(packet.title, 'Stay signed in?');
        assert.ok(answer(packet, { value, hide: true }));
      },
      react({ node, nodes, show }) {
        if (node.attrs.type === 'checkbox') return;
        assert.equal(node.attrs.id, value === 'yes' ? 'idSIButton9' : 'idBtn_Back');
        assert.ok(nodes.find((field) => field.attrs.type === 'checkbox').checked);
        show(null, DONE);
      },
    });
    assert.equal(await flow.open().complete, true);
  });
}

test('LON-CAPA uses the saved username and fills its own login form', async () => {
  const flow = scenario('loncapa', {
    site: 'loncapa',
    onStep(packet, { answer }) {
      if (packet.step !== 'loncapa') return;
      assert.equal(packet.title, 'Fixture LON-CAPA login');
      assert.equal(packet.username, 'fixture-user');
      assert.ok(answer(packet, { username: 'new-fixture-user', password: SECRET }));
    },
    react({ node, nodes, show }) {
      if (node.attrs.type !== 'submit') return;
      assert.equal(nodes.find((field) => field.attrs.name === 'uname').value, 'new-fixture-user');
      assert.equal(nodes.find((field) => field.attrs.name === 'udom').value, 'fixture-domain');
      assert.equal(nodes.find((field) => field.attrs.type === 'password').value, SECRET);
      show(null, LC);
    },
  });
  assert.equal(await flow.open().complete, true);
  assert.equal(flow.calls[0].options.host, LONCAPA_HOST);
  assert.deepEqual(flow.identities, [{ loncapaUser: 'new-fixture-user' }]);
});

test('timeout produces one recoverable terminal step at the deadline', async () => {
  const flow = scenario('approve');
  assert.equal(await flow.open().complete, false);
  assert.equal(TIMEOUT_MS, 180_000);
  assert.equal(flow.steps.at(-1).recoverable, true);
  assert.match(flow.steps.at(-1).message, /3 minutes/);
});

test('cancelled attempts reject answers and replacement cancels the previous attempt', async () => {
  const flow = scenario('email');
  const first = flow.open();
  const second = flow.open();
  assert.notEqual(first.attempt, second.attempt);
  assert.equal(flow.steps[0].step, 'cancelled');
  assert.equal(flow.steps[0].attempt, first.attempt);
  flow.runner.cancel('avenue', second.attempt);
  assert.equal(await first.complete, false);
  assert.equal(await second.complete, false);
  assert.equal(flow.answer(flow.steps[1], { value: ACCOUNT }), false);
  assert.deepEqual(flow.calls, []);
});

test('an old step ID is ignored even when the attempt still matches', async () => {
  let old;
  const flow = scenario('approve', {
    onStep(packet, { answer, runner }) {
      if (packet.step === 'approve') {
        old = packet;
        answer(packet, { switch: true });
      }
      if (packet.step === 'options') {
        assert.equal(answer(old, { choice: '1' }), false);
        assert.ok(answer(packet, { choice: '1' }));
      }
      if (packet.step === 'code') runner.cancel(packet.site, packet.attempt);
    },
    react({ node, show }) {
      if (node.attrs.id === 'signInAnotherWay') show('options');
      if (node.attrs['data-value'] === 'otp') show('app-code');
    },
  });
  await flow.open().complete;
  assert.deepEqual(flow.calls.map(({ argument }) => argument.action), ['switch', 'choice']);
});

test('renderer digit splitting strips pasted separators, caps at six and preserves leading zeroes', () => {
  assert.deepEqual([...digits('0 12-3x45 6')], ['0', '1', '2', '3', '4', '5']);
  assert.equal(digits('00123'), '00123');
  assert.equal(digits('letters'), '');
});
