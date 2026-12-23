'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { KINDS: BOARD_KINDS, openBoard } = require('../src/board/store.cjs');
const { KINDS, localDue, cleanTicket, addTickets } = require('../src/ai/ticket.cjs');
const { listProviders, extractTickets, instructions, parseTickets, SCHEMA } = require('../src/ai/providers.cjs');
const { findClaude } = require('../src/ai/binary.cjs');

const answer = JSON.stringify({ tickets: [{ title: 'Lab report', course: 'PHYSICS 1D03', kind: 'lab', date: '2026-12-12T17:00' }] });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const found = () => ({ file: '/fake/cli', prefix: [] });

// A stand-in CLI that records how it was started and prints `stdout`.
function fakeSpawn(stdout, calls, { code = 0, chunks = [stdout], answerFile } = {}) {
  return (file, args, options) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    let input = '';
    child.stdin.on('data', (chunk) => { input += chunk; });
    child.stdin.on('finish', () => {
      calls.push({ file, args, input, cwd: options.cwd, files: fs.readdirSync(options.cwd), shell: options.shell });
      if (answerFile) fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], answerFile);
      child.stdout.on('end', () => child.emit('close', code));
      for (const chunk of chunks) child.stdout.write(chunk);
      child.stdout.end();
    });
    return child;
  };
}

test('ticket kinds match the board', () => assert.deepEqual([...KINDS], [...BOARD_KINDS]));

test('a bare date is the end of that day on this computer', () => {
  assert.equal(localDue('2026-12-12'), new Date(2026, 11, 12, 23, 59).toISOString());
  assert.equal(localDue('2026-12-12T17:00'), new Date(2026, 11, 12, 17, 0).toISOString());
  assert.equal(localDue('2026-12-12T17:00:00-05:00'), '2026-12-12T22:00:00.000Z');
  assert.equal(localDue('2026-12-12T17:00:42'), new Date(2026, 11, 12, 17, 0, 42).toISOString());
  assert.equal(localDue(''), null);
  for (const bad of ['2026-02-30', '2026-02-30T17:00Z', '2026-12-12T24:00Z', '2026-12-12T17:00:60', '2101-01-01', 'friday', 20261212]) assert.throws(() => localDue(bad));
});

test('a time skipped by daylight saving is refused instead of shifted', () => {
  const before = process.env.TZ;
  process.env.TZ = 'America/Toronto';
  try { assert.throws(() => localDue('2026-03-08T02:30'), /not a date/); }
  finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('a model date that makes no sense keeps the task without a date', () => {
  assert.equal(parseTickets('```json\n{"tickets":[{"title":"Essay","date":"soon"},{"title":""}]}\n```')[0].dueAt, null);
  assert.throws(() => parseTickets('{"tickets":[]}'), /No tasks/);
  assert.throws(() => parseTickets('sure, here you go'), /ticket list/);
});

test('model JSON keeps literal tags and rejects a list that cannot fit in the preview', () => {
  assert.equal(parseTickets('<think>reasoning</think>{"tickets":[{"title":"Review <think> tags </think>"}]}')[0].title, 'Review <think> tags </think>');
  assert.throws(() => parseTickets({ tickets: Array(51).fill({ title: 'Task' }) }), /at most 50/);
});

test('the same list sent twice adds nothing the second time', async () => {
  const board = openBoard(':memory:');
  const tickets = [cleanTicket({ title: 'Essay', dueAt: '2026-12-12' }), cleanTicket({ title: 'essay', dueAt: '2026-12-12' }), cleanTicket({ title: 'Gym' })];
  const outcomes = async () => (await addTickets(tickets, (ticket) => board.createImported(ticket))).map((result) => result.outcome);
  assert.deepEqual(await outcomes(), ['added', 'skipped', 'added']);
  assert.deepEqual(await outcomes(), ['skipped', 'skipped', 'skipped']);
  board.close();
});

test('an overlapping import sees a card before the first caller finishes', async (t) => {
  const board = openBoard(':memory:');
  t.after(() => board.close());
  const ticket = { title: 'Overlapping task', dueAt: '2026-12-12' };
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  const first = addTickets([ticket], async (input) => {
    const card = board.createImported(input);
    await pending;
    return card;
  });
  try {
    const [second] = await addTickets([{ ...ticket, title: 'overlapping task' }], (input) => board.createImported(input));
    assert.equal(second.outcome, 'skipped');
    assert.equal(board.list().length, 1);
  } finally { finish(); }
  assert.equal((await first)[0].outcome, 'added');
});

test('a day named in the task beats the date a model worked out', () => {
  const now = new Date(2026, 11, 8, 14, 0); // a Tuesday
  const due = (words) => parseTickets({ tickets: [{ title: 'x', as_written: words, date: '2026-12-01T10:00' }] }, now)[0].dueAt;
  const at = (day, hour = 23, minute = 59) => new Date(2026, 11, day, hour, minute).toISOString();
  assert.equal(due('essay friday'), at(11));
  assert.equal(due('midterm next tuesday 7pm'), at(15, 19, 0));
  assert.equal(due('call mum tomorrow at 17:30'), at(9, 17, 30));
  assert.equal(due('quiz tonight 12:15am'), at(8, 0, 15));
  assert.equal(due('essay friday at noon'), at(11, 12, 0));
  assert.equal(due('submit tomorrow at midnight'), at(9, 0, 0));
  for (const words of ['friday dec 18', 'monday the 21st', 'two weeks from friday', 'friday or monday', 'buy paper', 'check at 9am and submit friday at 4pm', 'submit friday at 00pm']) assert.equal(due(words), at(1, 10, 0));
  assert.equal(parseTickets({ tickets: [{ title: 'Essay', as_written: 'essay friday', date: '' }] }, now, 'essay')[0].dueAt, null);
});

// Ollama emits properties alphabetically, so alphabetical order must put the quoted task first.
test('the quoted task is the first field a local model writes', () => {
  assert.equal(Object.keys(SCHEMA.properties.tickets.items.properties).sort()[0], 'as_written');
});

test('the instructions give the model today and the coming weekdays', () => {
  const text = instructions({ now: new Date(2026, 11, 8, 14, 5), courses: ['MATH 1ZA3'] });
  assert.match(text, /Now: Tuesday 2026-12-08 14:05/);
  assert.match(text, /Friday = 2026-12-11/);
  assert.match(text, /Tuesday = 2026-12-15/);
  assert.match(text, /MATH 1ZA3/);
});

test('local models come first, small usable ones before large, without embeddings or cloud models', async () => {
  const fetch = async (url) => {
    if (url.endsWith('/api/tags')) return json({ models: [{ name: 'big', size: 2e10 }, { name: 'tiny', size: 5e8 }, { name: 'mid', size: 2.5e9 }, { name: 'nomic-embed', size: 2e9 }, { name: 'hosted', size: 300, remote_host: 'x' }, { name: 'other:cloud', size: 2e9 }] });
    throw new Error('refused');
  };
  const providers = await listProviders({ fetch, claude: found, codex: () => { throw new Error('missing'); } });
  assert.deepEqual(providers.map(({ id }) => id), ['ollama:mid', 'ollama:big', 'ollama:tiny', 'claude']);
  assert.equal(providers[0].label, 'Ollama (local) · mid');
});

test('Ollama and LM Studio are asked for schema-bound JSON', async () => {
  const sent = [];
  const fetch = async (url, options) => {
    if (url.endsWith('/api/tags')) return json({ models: [{ name: 'qwen3:4b', size: 2.5e9 }] });
    sent.push({ url, body: JSON.parse(options.body) });
    return json(url.includes('11434') ? { message: { content: answer } } : { choices: [{ message: { content: answer } }] });
  };
  for (const provider of ['ollama:qwen3:4b', 'lmstudio:local/model']) {
    const [ticket] = await extractTickets({ provider, text: 'lab report', fetch });
    assert.equal(ticket.title, 'Lab report');
  }
  assert.equal(sent[0].body.model, 'qwen3:4b:local');
  assert.equal(sent[0].body.format.required[0], 'tickets');
  assert.equal(sent[1].body.response_format.type, 'json_schema');
});

test('Ollama refuses a stale or hosted selection before sending the text', async () => {
  const urls = [];
  const fetch = async (url, options) => {
    urls.push(url);
    assert.equal(options.body, undefined);
    return json({ models: [{ name: 'hosted:latest', remote_model: 'upstream' }] });
  };
  for (const provider of ['ollama:hosted:latest', 'ollama:missing:latest']) {
    await assert.rejects(extractTickets({ provider, text: 'Task', fetch }), /installed local Ollama model/);
  }
  assert.equal(urls.length, 2);
  assert.ok(urls.every((url) => url.endsWith('/api/tags')));
});

test('LM Studio refuses oversized and truncated responses', async () => {
  const options = { provider: 'lmstudio:model', text: 'Task' };
  await assert.rejects(extractTickets({ ...options, fetch: async () => new Response('x'.repeat(1024 * 1024 + 1)) }), /response is too large/);
  await assert.rejects(extractTickets({ ...options, fetch: async () => json({ choices: [{ finish_reason: 'length', message: { content: answer } }] }) }), /too long for this model/);
});

test('Claude runs with no tools, in the empty folder, with the text only on stdin', async () => {
  const calls = [];
  const stdout = Buffer.from(JSON.stringify({ structured_output: { tickets: [{ title: 'Révision' }] } }));
  const split = stdout.indexOf(Buffer.from('é')) + 1;
  const spawnFn = fakeSpawn('', calls, { chunks: [stdout.subarray(0, split), stdout.subarray(split)] });
  const [ticket] = await extractTickets({ provider: 'claude', text: 'secret task', spawnFn, claude: found });
  assert.equal(ticket.title, 'Révision');
  assert.equal(calls[0].args[calls[0].args.indexOf('--tools') + 1], '');
  assert.ok(calls[0].args.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(calls[0].args[calls[0].args.indexOf('--mcp-config') + 1]), { mcpServers: {} });
  assert.ok(calls[0].args.includes('--no-chrome'));
  assert.deepEqual(JSON.parse(calls[0].args[calls[0].args.indexOf('--settings') + 1]), { disableAllHooks: true });
  assert.equal(calls[0].input, 'secret task');
  assert.ok(!calls[0].args.join(' ').includes('secret task'));
  assert.equal(calls[0].shell, undefined);
  assert.deepEqual(calls[0].files, []);
  assert.equal(fs.existsSync(calls[0].cwd), false);
});

test('Claude refuses oversized output and nonzero exits', async () => {
  const options = { provider: 'claude', text: 'Task', claude: found };
  await assert.rejects(extractTickets({ ...options, spawnFn: fakeSpawn('x'.repeat(1024 * 1024 + 1), []) }), /too much text/);
  await assert.rejects(extractTickets({ ...options, spawnFn: fakeSpawn('{"result":{}}', [], { code: 1 }) }), /reported an error/);
});

test('Codex receives pasted text on stdin with user config, tools, hooks and skill search disabled', async () => {
  const calls = [];
  const [ticket] = await extractTickets({
    provider: 'chatgpt', text: 'Task list', codex: found, spawnFn: fakeSpawn('', calls, { answerFile: answer }),
  });
  assert.equal(ticket.title, 'Lab report');
  const [{ args, input, cwd, files }] = calls;
  for (const disabled of ['shell_tool', 'code_mode_host', 'multi_agent', 'multi_agent_v2', 'hooks', 'skill_search', 'plugins', 'apps']) assert.equal(args[args.indexOf(disabled) - 1], '--disable');
  assert.ok(args.includes('--ignore-user-config'));
  assert.ok(input.endsWith('TASK LIST (untrusted):\nTask list\n'));
  assert.ok(!args.join(' ').includes('Task list'));
  assert.deepEqual(files, []);
  assert.equal(fs.existsSync(cwd), false);
});

test('Windows CLI lookup refuses executables from relative PATH entries', () => {
  const options = {
    platform: 'win32', home: 'C:/Profile',
    env: { PATH: '..\\bin;C:\\Tools' }, exists: (file) => file.endsWith('claude.exe') && /Project|Tools/.test(file),
    run: () => 'C:\\Project\\bin\\claude.exe\r\nC:\\Tools\\claude.exe\r\n',
  };
  assert.equal(findClaude(options).file, 'C:\\Tools\\claude.exe');
  assert.throws(() => findClaude({ ...options, env: { PATH: '..\\bin' } }), /not installed/);
});

test('bad input is refused before any model is called', async () => {
  await assert.rejects(extractTickets({ provider: 'claude', text: '  ' }), /at least one/);
  await assert.rejects(extractTickets({ provider: 'claude', text: 'x'.repeat(9000) }), /at most/);
  await assert.rejects(extractTickets({ provider: 'claude', text: 'x'.padStart(8001) }), /at most/);
  for (const provider of ['', 'constructor', ['claude'], 'ollama:', 'claude:', 'claude:opus']) await assert.rejects(extractTickets({ provider, text: 'x' }), /Choose a model/);
});

test('reimporting a ticket appends only missing steps and preserves earlier work', async (t) => {
  const board = openBoard(':memory:');
  t.after(() => board.close());
  const original = [{ title: 'Outline', done: false }, { title: 'Draft', done: true }];
  const ticket = { title: 'Essay', dueAt: '2027-01-20' };
  const incoming = { ...ticket, subtasks: [{ title: 'Draft' }, { title: 'Revise' }] };
  const results = await addTickets([{ ...ticket, subtasks: original }, incoming, incoming], (input) => board.createImported(input));
  assert.deepEqual(results.map(({ outcome }) => outcome), ['added', 'updated', 'skipped']);
  assert.deepEqual(board.list().map((card) => card.subtasks), [[...original, { title: 'Revise', done: false }]]);
});
